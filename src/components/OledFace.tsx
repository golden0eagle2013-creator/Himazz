import React, { useEffect, useId, useRef } from 'react';
import {
  CHARACTER_POSES,
  type CharacterState,
  expressionToCharacterState,
  type LaughVariant,
} from '../lib/character';
import { type Expression } from '../lib/face';

export type AssistantPhase = 'idle' | 'listening' | 'thinking' | 'speaking' | 'muted' | 'error';

interface OledFaceProps {
  expression: Expression;
  phase: AssistantPhase;
  audioLevel: number; // 0..1 live TTS playback amplitude
  micLevel?: number; // 0..1 live mic VAD level
  characterState?: CharacterState; // optional explicit 14-state override from centralized controller
  laughVariant?: LaughVariant;
  compact?: boolean;
  onTap?: () => void;
  ariaLabel?: string;
}

function resolveVisualState(
  explicit: CharacterState | undefined,
  phase: AssistantPhase,
  expression: Expression
): CharacterState {
  if (explicit) return explicit;
  if (phase === 'listening') return 'LISTENING';
  if (phase === 'speaking') return 'SPEAKING';
  if (phase === 'thinking') return 'THINKING';
  if (phase === 'error') return 'ERROR';
  return expressionToCharacterState(expression);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function buildMouthPath(
  halfW: number,
  cornerY: number,
  midY: number,
  openH: number,
  wave: boolean
): string {
  const lx = 160 - halfW;
  const rx = 160 + halfW;
  if (wave && openH < 4) {
    return `M ${lx.toFixed(1)} ${cornerY.toFixed(1)} Q ${(160 - halfW * 0.5).toFixed(1)} ${(cornerY - 8).toFixed(1)} 160 ${midY.toFixed(1)} Q ${(160 + halfW * 0.5).toFixed(1)} ${(cornerY + 8).toFixed(1)} ${rx.toFixed(1)} ${(cornerY - 2).toFixed(1)}`;
  }
  if (openH > 3) {
    const topY = midY - openH * 0.5;
    const botY = midY + openH * 0.55;
    return `M ${lx.toFixed(1)} ${topY.toFixed(1)} Q 160 ${(topY - 3).toFixed(1)} ${rx.toFixed(1)} ${topY.toFixed(1)} Q ${(rx + 2).toFixed(1)} ${midY.toFixed(1)} 160 ${botY.toFixed(1)} Q ${(lx - 2).toFixed(1)} ${midY.toFixed(1)} ${lx.toFixed(1)} ${topY.toFixed(1)} Z`;
  }
  return `M ${lx.toFixed(1)} ${cornerY.toFixed(1)} Q 160 ${midY.toFixed(1)} ${rx.toFixed(1)} ${cornerY.toFixed(1)}`;
}

/**
 * Lightweight, 60fps living digital character face driven by a single
 * requestAnimationFrame interpolation loop via direct SVG refs (zero React re-render churn).
 */
export const OledFace: React.FC<OledFaceProps> = ({
  expression,
  phase,
  audioLevel,
  micLevel = 0,
  characterState,
  laughVariant = 'chuckle',
  compact = false,
  onTap,
  ariaLabel,
}) => {
  const uid = useId().replace(/:/g, '');
  const activeState = resolveVisualState(characterState, phase, expression);
  const pose = CHARACTER_POSES[activeState];

  const isMuted = phase === 'muted' && activeState === 'IDLE';
  const effectivePrimary = isMuted ? '#64748B' : pose.primaryColor;
  const effectiveSecondary = isMuted ? '#334155' : pose.secondaryColor;

  // Refs updated by the rAF loop so chat message rendering never janks the face
  const stateRef = useRef<CharacterState>(activeState);
  const laughRef = useRef<LaughVariant>(laughVariant);
  const audioRef = useRef(audioLevel);
  const micRef = useRef(micLevel);
  const phaseRef = useRef(phase);

  stateRef.current = activeState;
  laughRef.current = laughVariant;
  audioRef.current = audioLevel;
  micRef.current = micLevel;
  phaseRef.current = phase;

  const auraRef = useRef<HTMLDivElement | null>(null);
  const headRef = useRef<SVGGElement | null>(null);
  const leftEarRef = useRef<SVGGElement | null>(null);
  const rightEarRef = useRef<SVGGElement | null>(null);
  const leftEyeGroupRef = useRef<SVGGElement | null>(null);
  const rightEyeGroupRef = useRef<SVGGElement | null>(null);
  const leftLidRectRef = useRef<SVGRectElement | null>(null);
  const rightLidRectRef = useRef<SVGRectElement | null>(null);
  const leftPupilRef = useRef<SVGCircleElement | null>(null);
  const rightPupilRef = useRef<SVGCircleElement | null>(null);
  const leftBrowRef = useRef<SVGRectElement | null>(null);
  const rightBrowRef = useRef<SVGRectElement | null>(null);
  const mouthPathRef = useRef<SVGPathElement | null>(null);
  const mouthCavityRef = useRef<SVGPathElement | null>(null);
  const waveBarsRef = useRef<SVGGElement | null>(null);
  const waveLinesRef = useRef<Array<SVGLineElement | null>>([]);
  const cheekLeftRef = useRef<SVGEllipseElement | null>(null);
  const cheekRightRef = useRef<SVGEllipseElement | null>(null);

  useEffect(() => {
    if (compact) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let lastTs = performance.now();
    let elapsed = 0;

    // Blink & saccade internal state
    let nextBlinkAt = 2400 + Math.random() * 2400;
    let blinkProgress = 0; // 0 = open, 1 = closed
    let blinkPhase: 'open' | 'closing' | 'opening' = 'open';
    let doubleBlinkQueued = false;

    let nextGazeAt = 2000;
    let gazeTargetX = 0;
    let gazeTargetY = 0;

    // Smooth current interpolated values
    const cur = {
      headTilt: 0,
      headY: 0,
      leftEarTilt: -6,
      rightEarTilt: 6,
      leftEarSpread: 0,
      rightEarSpread: 0,
      earY: 0,
      leftLid: 0,
      rightLid: 0,
      eyeScaleX: 1,
      leftEyeScaleY: 1,
      rightEyeScaleY: 1,
      eyeTiltLeft: 0,
      eyeTiltRight: 0,
      pupilScale: 1,
      gazeX: 0,
      gazeY: 0,
      leftBrowY: 0,
      rightBrowY: 0,
      leftBrowTilt: 0,
      rightBrowTilt: 0,
      mouthHalfW: 24,
      mouthCornerY: 173,
      mouthMidY: 184,
      mouthOpenH: 0,
      cheekOpacity: 0.08,
      auraScale: 1,
      auraOpacity: 0.45,
      smoothAudio: 0,
      smoothMic: 0,
    };

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      elapsed += dt;
      const nowMs = ts;

      const s = stateRef.current;
      const target = CHARACTER_POSES[s];
      const lv = laughRef.current;
      const isMutedNow = phaseRef.current === 'muted' && s === 'IDLE';

      cur.smoothAudio = lerp(cur.smoothAudio, clamp(audioRef.current, 0, 1), Math.min(1, dt * 18));
      cur.smoothMic = lerp(cur.smoothMic, clamp(micRef.current, 0, 1), Math.min(1, dt * 16));

      // Natural blinking logic (paused softly when sleeping or arc-happy)
      if (s === 'SLEEPING') {
        blinkProgress = 0;
        blinkPhase = 'open';
      } else if (nowMs >= nextBlinkAt && blinkPhase === 'open') {
        blinkPhase = 'closing';
      }
      if (blinkPhase === 'closing') {
        blinkProgress += dt * 11;
        if (blinkProgress >= 1) {
          blinkProgress = 1;
          blinkPhase = 'opening';
        }
      } else if (blinkPhase === 'opening') {
        blinkProgress -= dt * 8.5;
        if (blinkProgress <= 0) {
          blinkProgress = 0;
          blinkPhase = 'open';
          if (doubleBlinkQueued) {
            doubleBlinkQueued = false;
            nextBlinkAt = nowMs + 140;
          } else {
            doubleBlinkQueued = Math.random() < 0.16 && s !== 'BORED' && s !== 'YAWNING';
            nextBlinkAt =
              nowMs + (s === 'BORED' ? 2400 + Math.random() * 2000 : 2800 + Math.random() * 3400);
          }
        }
      }

      // Micro-saccade gaze drift
      if (nowMs >= nextGazeAt) {
        if (s === 'THINKING') {
          gazeTargetX = (Math.random() - 0.25) * 9;
          gazeTargetY = (Math.random() - 0.65) * 6;
          nextGazeAt = nowMs + 1600 + Math.random() * 1400;
        } else if (s === 'LISTENING') {
          gazeTargetX = (Math.random() - 0.5) * 3;
          gazeTargetY = (Math.random() - 0.5) * 2;
          nextGazeAt = nowMs + 1800 + Math.random() * 1400;
        } else if (s === 'BORED') {
          gazeTargetX = (Math.random() < 0.5 ? -1 : 1) * (6 + Math.random() * 6);
          gazeTargetY = (Math.random() - 0.2) * 5;
          nextGazeAt = nowMs + 2200 + Math.random() * 2400;
        } else {
          gazeTargetX = (Math.random() - 0.5) * 8;
          gazeTargetY = (Math.random() - 0.5) * 4;
          nextGazeAt = nowMs + 2600 + Math.random() * 2600;
        }
      }

      // Dynamic alive offsets per state
      let dynHeadTilt = 0;
      let dynHeadY = 0;
      let dynEarTiltL = 0;
      let dynEarTiltR = 0;
      let dynEarY = 0;
      let dynMouthOpen = target.mouthOpenHeight;
      let dynMouthHalfW = target.mouthHalfWidth;
      let dynBreath = 0;

      if (!prefersReduced) {
        const breathSpeed = s === 'SLEEPING' ? 1.15 : s === 'SURPRISED' || s === 'LAUGHING' ? 2.4 : 1.7;
        dynBreath = Math.sin(elapsed * breathSpeed);
        dynHeadY += dynBreath * (s === 'SLEEPING' ? 3.5 : 2.6);

        if (s === 'IDLE') {
          dynHeadTilt = Math.sin(elapsed * 0.7) * 1.4;
          // Occasional cute ear twitch
          const twitch = Math.sin(elapsed * 0.9) > 0.985 ? -8 : 0;
          dynEarTiltL = twitch + Math.sin(elapsed * 1.1) * 1.6;
          dynEarTiltR = Math.cos(elapsed * 1.05) * 1.6;
        } else if (s === 'LISTENING') {
          // Cute reactive ears tilting out toward the user's voice!
          const micBoost = cur.smoothMic * 14;
          dynEarTiltL = -micBoost * 0.9 + Math.sin(elapsed * 5.2) * (1.8 + cur.smoothMic * 4);
          dynEarTiltR = micBoost * 0.9 + Math.cos(elapsed * 5.6) * (1.8 + cur.smoothMic * 4);
          dynEarY = -cur.smoothMic * 5;
          dynHeadTilt = Math.sin(elapsed * 1.9) * 1.8 - cur.smoothMic * 2.5;
          dynHeadY -= cur.smoothMic * 4;
        } else if (s === 'THINKING') {
          dynHeadTilt = Math.sin(elapsed * 1.2) * 3.2;
          dynEarTiltL = Math.sin(elapsed * 1.8) * 3;
          dynEarTiltR = -Math.sin(elapsed * 1.8) * 4;
        } else if (s === 'SPEAKING') {
          dynMouthOpen = 6 + cur.smoothAudio * 34;
          dynMouthHalfW = 19 + cur.smoothAudio * 14;
          dynHeadY -= cur.smoothAudio * 3.5;
          dynHeadTilt = Math.sin(elapsed * 3.4) * (1.2 + cur.smoothAudio * 2.4);
          dynEarTiltL = -cur.smoothAudio * 6;
          dynEarTiltR = cur.smoothAudio * 6;
        } else if (s === 'LAUGHING') {
          // Three distinct laugh motion signatures!
          if (lv === 'giggle') {
            dynHeadTilt = Math.sin(elapsed * 18) * 5;
            dynHeadY += Math.abs(Math.sin(elapsed * 15)) * -6;
            dynEarTiltL = Math.sin(elapsed * 18) * 10;
            dynEarTiltR = Math.sin(elapsed * 18) * 10;
            dynMouthOpen = 16 + Math.abs(Math.sin(elapsed * 14)) * 14;
          } else if (lv === 'chuckle') {
            dynHeadTilt = Math.sin(elapsed * 7) * 3.5;
            dynHeadY += Math.sin(elapsed * 11) * -7;
            dynEarTiltL = -Math.abs(Math.sin(elapsed * 11)) * 12;
            dynEarTiltR = Math.abs(Math.sin(elapsed * 11)) * 12;
            dynMouthOpen = 20 + Math.sin(elapsed * 11) * 10;
          } else {
            // hearty belly laugh
            dynHeadTilt = Math.sin(elapsed * 5.5) * 9 - 4;
            dynHeadY += Math.sin(elapsed * 9.5) * -11;
            dynEarTiltL = -10 + Math.sin(elapsed * 9.5) * 14;
            dynEarTiltR = 10 - Math.sin(elapsed * 9.5) * 14;
            dynMouthOpen = 28 + Math.abs(Math.sin(elapsed * 9.5)) * 15;
            dynMouthHalfW = 36 + Math.abs(Math.sin(elapsed * 9.5)) * 5;
          }
        } else if (s === 'SURPRISED') {
          dynHeadY += Math.sin(elapsed * 9) * 1.4;
          dynEarY = -2 + Math.sin(elapsed * 10) * 1.5;
        } else if (s === 'YAWNING') {
          // Smooth expanding & relaxing yawn cycle
          const yCycle = Math.max(0, Math.sin(elapsed * 1.7));
          dynMouthOpen = 12 + yCycle * 34;
          dynMouthHalfW = 14 + yCycle * 10;
          dynHeadY -= yCycle * 6;
          dynHeadTilt = -2 + yCycle * 4;
        } else if (s === 'SLEEPING') {
          dynMouthOpen = 3 + (dynBreath + 1) * 2.5;
          dynHeadTilt = -7 + dynBreath * 1.5;
        } else if (s === 'WAKING_UP') {
          dynHeadY = -8 + Math.sin(elapsed * 5) * 5;
          dynEarY = -4 - Math.abs(Math.sin(elapsed * 4)) * 6;
          dynMouthOpen = 8 + Math.abs(Math.sin(elapsed * 4)) * 8;
        } else if (s === 'ERROR') {
          dynHeadTilt = Math.sin(elapsed * 12) * Math.exp(-((elapsed % 3) * 2)) * 4;
        }
      }

      // Smooth spring-like damping
      const k = Math.min(1, dt * 8.5);
      const fastK = Math.min(1, dt * 16);

      cur.headTilt = lerp(cur.headTilt, target.headTiltDeg + dynHeadTilt, k);
      cur.headY = lerp(cur.headY, target.headOffsetY + dynHeadY, k);
      cur.leftEarTilt = lerp(cur.leftEarTilt, target.leftEarTilt + dynEarTiltL, k);
      cur.rightEarTilt = lerp(cur.rightEarTilt, target.rightEarTilt + dynEarTiltR, k);
      cur.leftEarSpread = lerp(cur.leftEarSpread, target.leftEarSpread, k);
      cur.rightEarSpread = lerp(cur.rightEarSpread, target.rightEarSpread, k);
      cur.earY = lerp(cur.earY, target.earY + dynEarY, k);

      const lidTargetL = clamp(Math.max(target.leftEyelid, blinkProgress), 0, 1);
      const lidTargetR = clamp(Math.max(target.rightEyelid, blinkProgress), 0, 1);
      cur.leftLid = lerp(cur.leftLid, lidTargetL, fastK);
      cur.rightLid = lerp(cur.rightLid, lidTargetR, fastK);

      cur.eyeScaleX = lerp(cur.eyeScaleX, target.eyeScaleX, k);
      cur.leftEyeScaleY = lerp(cur.leftEyeScaleY, target.leftEyeScaleY, k);
      cur.rightEyeScaleY = lerp(cur.rightEyeScaleY, target.rightEyeScaleY, k);
      cur.eyeTiltLeft = lerp(cur.eyeTiltLeft, target.eyeTiltLeft, k);
      cur.eyeTiltRight = lerp(cur.eyeTiltRight, target.eyeTiltRight, k);
      cur.pupilScale = lerp(cur.pupilScale, target.pupilScale, k);
      cur.gazeX = lerp(cur.gazeX, target.gazeX + (s === 'SLEEPING' ? 0 : gazeTargetX * 0.65), k);
      cur.gazeY = lerp(cur.gazeY, target.gazeY + (s === 'SLEEPING' ? 0 : gazeTargetY * 0.65), k);

      cur.leftBrowY = lerp(cur.leftBrowY, target.leftBrowY, k);
      cur.rightBrowY = lerp(cur.rightBrowY, target.rightBrowY, k);
      cur.leftBrowTilt = lerp(cur.leftBrowTilt, target.leftBrowTilt, k);
      cur.rightBrowTilt = lerp(cur.rightBrowTilt, target.rightBrowTilt, k);

      cur.mouthHalfW = lerp(cur.mouthHalfW, dynMouthHalfW, fastK);
      cur.mouthCornerY = lerp(cur.mouthCornerY, target.mouthCornerY, k);
      cur.mouthMidY = lerp(cur.mouthMidY, target.mouthMidY, k);
      cur.mouthOpenH = lerp(cur.mouthOpenH, dynMouthOpen, fastK);
      cur.cheekOpacity = lerp(cur.cheekOpacity, target.cheekOpacity, k);

      const levelBoost = s === 'SPEAKING' ? cur.smoothAudio : s === 'LISTENING' ? cur.smoothMic : 0;
      const breathScale = 1 + dynBreath * 0.025 + levelBoost * 0.14;
      cur.auraScale = lerp(cur.auraScale, breathScale, fastK);
      cur.auraOpacity = lerp(
        cur.auraOpacity,
        isMutedNow ? 0.14 : clamp(target.glowOpacity + levelBoost * 0.25, 0.16, 0.95),
        k
      );

      // Apply directly to DOM refs
      if (auraRef.current) {
        auraRef.current.style.transform = `scale(${cur.auraScale.toFixed(3)})`;
        auraRef.current.style.opacity = cur.auraOpacity.toFixed(3);
      }

      if (headRef.current) {
        headRef.current.style.transformOrigin = '160px 132px';
        headRef.current.style.transform = `translateY(${cur.headY.toFixed(2)}px) rotate(${cur.headTilt.toFixed(2)}deg)`;
      }

      if (leftEarRef.current) {
        leftEarRef.current.style.transformOrigin = '74px 48px';
        leftEarRef.current.style.transform = `translate(${cur.leftEarSpread.toFixed(2)}px, ${cur.earY.toFixed(2)}px) rotate(${cur.leftEarTilt.toFixed(2)}deg)`;
      }
      if (rightEarRef.current) {
        rightEarRef.current.style.transformOrigin = '246px 48px';
        rightEarRef.current.style.transform = `translate(${cur.rightEarSpread.toFixed(2)}px, ${cur.earY.toFixed(2)}px) rotate(${cur.rightEarTilt.toFixed(2)}deg)`;
      }

      if (leftEyeGroupRef.current) {
        leftEyeGroupRef.current.style.transformOrigin = '102px 104px';
        leftEyeGroupRef.current.style.transform = `translate(${(cur.gazeX * 0.5).toFixed(2)}px, ${(cur.gazeY * 0.5).toFixed(2)}px) rotate(${cur.eyeTiltLeft.toFixed(2)}deg) scale(${cur.eyeScaleX.toFixed(3)}, ${cur.leftEyeScaleY.toFixed(3)})`;
      }
      if (rightEyeGroupRef.current) {
        rightEyeGroupRef.current.style.transformOrigin = '218px 104px';
        rightEyeGroupRef.current.style.transform = `translate(${(cur.gazeX * 0.5).toFixed(2)}px, ${(cur.gazeY * 0.5).toFixed(2)}px) rotate(${cur.eyeTiltRight.toFixed(2)}deg) scale(${cur.eyeScaleX.toFixed(3)}, ${cur.rightEyeScaleY.toFixed(3)})`;
      }

      // Independent upper eyelid shutters inside eye clip paths
      const leftLidH = clamp(cur.leftLid, 0, 1) * 90;
      const rightLidH = clamp(cur.rightLid, 0, 1) * 90;
      if (leftLidRectRef.current) leftLidRectRef.current.setAttribute('height', leftLidH.toFixed(2));
      if (rightLidRectRef.current) rightLidRectRef.current.setAttribute('height', rightLidH.toFixed(2));

      if (leftPupilRef.current) {
        leftPupilRef.current.setAttribute('cx', (102 + cur.gazeX * 0.95).toFixed(2));
        leftPupilRef.current.setAttribute('cy', (104 + cur.gazeY * 0.85).toFixed(2));
        leftPupilRef.current.setAttribute('r', (14 * cur.pupilScale).toFixed(2));
      }
      if (rightPupilRef.current) {
        rightPupilRef.current.setAttribute('cx', (218 + cur.gazeX * 0.95).toFixed(2));
        rightPupilRef.current.setAttribute('cy', (104 + cur.gazeY * 0.85).toFixed(2));
        rightPupilRef.current.setAttribute('r', (14 * cur.pupilScale).toFixed(2));
      }

      if (leftBrowRef.current) {
        leftBrowRef.current.style.transformOrigin = '102px 50px';
        leftBrowRef.current.style.transform = `translateY(${cur.leftBrowY.toFixed(2)}px) rotate(${cur.leftBrowTilt.toFixed(2)}deg)`;
      }
      if (rightBrowRef.current) {
        rightBrowRef.current.style.transformOrigin = '218px 50px';
        rightBrowRef.current.style.transform = `translateY(${cur.rightBrowY.toFixed(2)}px) rotate(${cur.rightBrowTilt.toFixed(2)}deg)`;
      }

      const showWave = s === 'LISTENING';
      if (waveBarsRef.current) {
        waveBarsRef.current.style.opacity = showWave ? '1' : '0';
      }
      if (showWave) {
        const amp = Math.max(0.18, cur.smoothMic);
        const heights = [0.35, 0.72, 1.0, 0.72, 0.35];
        waveLinesRef.current.forEach((line, idx) => {
          if (!line) return;
          const shimmer = 0.72 + Math.abs(Math.sin(elapsed * 7.5 + idx * 0.9)) * 0.45;
          const h = Math.min(26, amp * 26 * heights[idx] * shimmer + 3);
          line.setAttribute('y1', (178 - h).toFixed(2));
          line.setAttribute('y2', (178 + h).toFixed(2));
        });
      }

      if (mouthPathRef.current) {
        mouthPathRef.current.style.opacity = showWave ? '0.08' : '1';
        const d = buildMouthPath(
          cur.mouthHalfW,
          cur.mouthCornerY,
          cur.mouthMidY,
          cur.mouthOpenH,
          Boolean(target.mouthWave)
        );
        mouthPathRef.current.setAttribute('d', d);
        mouthPathRef.current.setAttribute(
          'fill',
          cur.mouthOpenH > 3 ? '#07111f' : 'none'
        );
      }
      if (mouthCavityRef.current) {
        if (!showWave && cur.mouthOpenH > 12) {
          mouthCavityRef.current.style.opacity = '0.68';
          const rx = Math.max(6, cur.mouthHalfW * 0.52);
          const cy = cur.mouthMidY + cur.mouthOpenH * 0.14;
          mouthCavityRef.current.setAttribute(
            'd',
            `M ${(160 - rx).toFixed(1)} ${cy.toFixed(1)} Q 160 ${(cy + cur.mouthOpenH * 0.32).toFixed(1)} ${(160 + rx).toFixed(1)} ${cy.toFixed(1)}`
          );
        } else {
          mouthCavityRef.current.style.opacity = '0';
        }
      }

      if (cheekLeftRef.current) cheekLeftRef.current.style.opacity = cur.cheekOpacity.toFixed(3);
      if (cheekRightRef.current) cheekRightRef.current.style.opacity = cur.cheekOpacity.toFixed(3);

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [compact]);

  const eyeGradId = `eye-grad-${uid}`;
  const earGradId = `ear-grad-${uid}`;
  const shellGradId = `shell-grad-${uid}`;
  const mouthGradId = `mouth-grad-${uid}`;
  const glowFilterId = `oled-glow-${uid}`;
  const softBlurId = `soft-halo-${uid}`;
  const leftClipId = `left-eye-clip-${uid}`;
  const rightClipId = `right-eye-clip-${uid}`;

  const staticMouthD = buildMouthPath(
    pose.mouthHalfWidth,
    pose.mouthCornerY,
    pose.mouthMidY,
    pose.mouthOpenHeight,
    Boolean(pose.mouthWave)
  );
  const useArcEyes = pose.eyeMode === 'arc-happy' || pose.eyeMode === 'arc-sleep';

  const WrapperTag = onTap ? 'button' : 'div';

  return (
    <WrapperTag
      type={onTap ? 'button' : undefined}
      onClick={onTap}
      aria-label={ariaLabel}
      data-character-state={activeState}
      className={`relative flex items-center justify-center select-none bg-transparent border-0 p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 rounded-full ${
        onTap ? 'cursor-pointer active:scale-[0.985] transition-transform duration-150' : ''
      } ${
        compact
          ? 'w-20 h-16'
          : 'w-[min(78vw,310px)] sm:w-[min(64vw,360px)] lg:w-[400px] aspect-[5/4]'
      }`}
    >
      {/* Pure radial neon ambient aura */}
      <div
        ref={auraRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-[-18%] rounded-full transition-colors duration-500"
        style={{
          background: `radial-gradient(circle at 50% 48%, ${effectivePrimary}36 0%, ${effectiveSecondary}20 40%, transparent 70%)`,
          opacity: isMuted ? 0.14 : pose.glowOpacity,
        }}
      />

      {/* Listening pulse ring */}
      {activeState === 'LISTENING' && !compact && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-[2%] rounded-full animate-himazz-ring"
          style={{
            boxShadow: `inset 0 0 0 1.5px ${effectivePrimary}66, 0 0 38px ${effectivePrimary}28`,
          }}
        />
      )}

      {/* Thinking orbital arc */}
      {activeState === 'THINKING' && !compact && (
        <svg
          aria-hidden="true"
          viewBox="0 0 400 400"
          className="pointer-events-none absolute inset-[-8%] w-[116%] h-[116%] animate-himazz-orbit opacity-70 overflow-visible"
        >
          <defs>
            <linearGradient id={`orbit-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor={effectivePrimary} stopOpacity="0.95" />
              <stop offset="60%" stopColor={effectiveSecondary} stopOpacity="0.5" />
              <stop offset="100%" stopColor={effectiveSecondary} stopOpacity="0" />
            </linearGradient>
          </defs>
          <circle
            cx="200"
            cy="200"
            r="168"
            fill="none"
            stroke={`url(#orbit-${uid})`}
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray="190 840"
          />
        </svg>
      )}

      <svg
        viewBox="-55 -55 430 340"
        className="relative z-10 w-full h-full overflow-visible"
        role="img"
        aria-label={`HIMAZZ character state: ${pose.labelEn}`}
      >
        <defs>
          <filter id={glowFilterId} x="-70%" y="-70%" width="240%" height="240%">
            <feGaussianBlur in="SourceGraphic" stdDeviation={compact ? 3.5 : 7} result="b1" />
            <feGaussianBlur in="SourceGraphic" stdDeviation={compact ? 1.5 : 2.6} result="b2" />
            <feMerge>
              <feMergeNode in="b1" />
              <feMergeNode in="b2" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>

          <filter id={softBlurId} x="-100%" y="-100%" width="300%" height="300%">
            <feGaussianBlur stdDeviation={compact ? 6 : 16} />
          </filter>

          <linearGradient id={shellGradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#0e172a" />
            <stop offset="55%" stopColor="#070c17" />
            <stop offset="100%" stopColor="#03050a" />
          </linearGradient>

          <linearGradient id={earGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={effectivePrimary} />
            <stop offset="100%" stopColor={effectiveSecondary} />
          </linearGradient>

          <linearGradient id={eyeGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#E0FBFF" />
            <stop offset="45%" stopColor={effectivePrimary} />
            <stop offset="100%" stopColor={effectiveSecondary} />
          </linearGradient>

          <linearGradient id={mouthGradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={effectiveSecondary} />
            <stop offset="50%" stopColor={effectivePrimary} />
            <stop offset="100%" stopColor={effectiveSecondary} />
          </linearGradient>

          <clipPath id={leftClipId}>
            <rect x="66" y="64" width="72" height="80" rx="34" />
          </clipPath>
          <clipPath id={rightClipId}>
            <rect x="182" y="64" width="72" height="80" rx="34" />
          </clipPath>
        </defs>

        {/* Main Head Group (breathing, tilting, bouncing, laughing, stretching) */}
        <g
          ref={headRef}
          style={
            compact
              ? {
                  transformOrigin: '160px 132px',
                  transform: `translateY(${pose.headOffsetY * 0.6}px) rotate(${pose.headTiltDeg * 0.8}deg)`,
                }
              : undefined
          }
        >
          {/* Left Expressive Movable Ear */}
          <g
            ref={leftEarRef}
            style={
              compact
                ? {
                    transformOrigin: '74px 48px',
                    transform: `translate(${pose.leftEarSpread * 0.7}px, ${pose.earY * 0.7}px) rotate(${pose.leftEarTilt}deg)`,
                  }
                : undefined
            }
          >
            <path
              d="M 46 66 Q 34 -4 88 22 L 94 60 Z"
              fill={`url(#${shellGradId})`}
              stroke={`url(#${earGradId})`}
              strokeWidth="2.6"
              strokeLinejoin="round"
            />
            <path
              d="M 55 56 Q 48 16 78 30 L 82 54 Z"
              fill={effectivePrimary}
              opacity={activeState === 'LISTENING' ? 0.52 : activeState === 'SLEEPING' ? 0.14 : 0.28}
              filter={compact ? undefined : `url(#${glowFilterId})`}
            />
          </g>

          {/* Right Expressive Movable Ear */}
          <g
            ref={rightEarRef}
            style={
              compact
                ? {
                    transformOrigin: '246px 48px',
                    transform: `translate(${pose.rightEarSpread * 0.7}px, ${pose.earY * 0.7}px) rotate(${pose.rightEarTilt}deg)`,
                  }
                : undefined
            }
          >
            <path
              d="M 274 66 Q 286 -4 232 22 L 226 60 Z"
              fill={`url(#${shellGradId})`}
              stroke={`url(#${earGradId})`}
              strokeWidth="2.6"
              strokeLinejoin="round"
            />
            <path
              d="M 265 56 Q 272 16 242 30 L 238 54 Z"
              fill={effectiveSecondary}
              opacity={activeState === 'LISTENING' ? 0.55 : activeState === 'SLEEPING' ? 0.14 : 0.28}
            />
          </g>

          {/* Sleek Futuristic Head Shell / OLED Visor */}
          <rect
            x="24"
            y="24"
            width="272"
            height="204"
            rx="84"
            fill={`url(#${shellGradId})`}
            stroke={`url(#${earGradId})`}
            strokeWidth="2.5"
            strokeOpacity={isMuted ? 0.35 : 0.72}
          />
          {/* Inner glossy obsidian screen */}
          <rect
            x="38"
            y="38"
            width="244"
            height="176"
            rx="72"
            fill="#02050c"
            stroke="rgba(255,255,255,0.06)"
            strokeWidth="1"
          />

          {/* Soft Under-Glow */}
          {!compact && (
            <g opacity={0.4} filter={`url(#${softBlurId})`}>
              <ellipse cx="102" cy="108" rx="34" ry="28" fill={effectivePrimary} />
              <ellipse cx="218" cy="108" rx="34" ry="28" fill={effectiveSecondary} />
            </g>
          )}

          {/* Expressive Cheek Glow */}
          <g>
            <ellipse
              ref={cheekLeftRef}
              cx="66"
              cy="154"
              rx="18"
              ry="8.5"
              fill="#A855F7"
              opacity={pose.cheekOpacity}
              filter={compact ? undefined : `url(#${softBlurId})`}
            />
            <ellipse
              ref={cheekRightRef}
              cx="254"
              cy="154"
              rx="18"
              ry="8.5"
              fill="#A855F7"
              opacity={pose.cheekOpacity}
              filter={compact ? undefined : `url(#${softBlurId})`}
            />
          </g>

          {/* Moving Eyebrows */}
          <g filter={`url(#${glowFilterId})`}>
            <rect
              ref={leftBrowRef}
              x="76"
              y="46"
              width="52"
              height="7"
              rx="3.5"
              fill={effectivePrimary}
              style={
                compact
                  ? {
                      transformOrigin: '102px 50px',
                      transform: `translateY(${pose.leftBrowY * 0.7}px) rotate(${pose.leftBrowTilt}deg)`,
                    }
                  : undefined
              }
            />
            <rect
              ref={rightBrowRef}
              x="192"
              y="46"
              width="52"
              height="7"
              rx="3.5"
              fill={effectivePrimary}
              style={
                compact
                  ? {
                      transformOrigin: '218px 50px',
                      transform: `translateY(${pose.rightBrowY * 0.7}px) rotate(${pose.rightBrowTilt}deg)`,
                    }
                  : undefined
              }
            />
          </g>

          {/* Eyes Layer */}
          <g filter={`url(#${glowFilterId})`}>
            {useArcEyes ? (
              <>
                {pose.eyeMode === 'arc-happy' ? (
                  <>
                    <path
                      d="M 70 116 Q 102 68 134 116"
                      fill="none"
                      stroke={`url(#${eyeGradId})`}
                      strokeWidth="14"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 186 116 Q 218 68 250 116"
                      fill="none"
                      stroke={`url(#${eyeGradId})`}
                      strokeWidth="14"
                      strokeLinecap="round"
                    />
                  </>
                ) : (
                  <>
                    <path
                      d="M 74 112 Q 102 128 130 112"
                      fill="none"
                      stroke={`url(#${eyeGradId})`}
                      strokeWidth="8"
                      strokeLinecap="round"
                      opacity="0.85"
                    />
                    <path
                      d="M 190 112 Q 218 128 246 112"
                      fill="none"
                      stroke={`url(#${eyeGradId})`}
                      strokeWidth="8"
                      strokeLinecap="round"
                      opacity="0.85"
                    />
                  </>
                )}
              </>
            ) : (
              <>
                {/* Left Eye with Independent Eyelid Shutter */}
                <g ref={leftEyeGroupRef} clipPath={`url(#${leftClipId})`}>
                  <rect
                    x="66"
                    y="64"
                    width="72"
                    height="80"
                    rx="34"
                    fill={`url(#${eyeGradId})`}
                    opacity={isMuted ? 0.5 : 0.96}
                  />
                  {/* Dynamic Pupil Core */}
                  <circle
                    ref={leftPupilRef}
                    cx={102 + pose.gazeX * 0.6}
                    cy={104 + pose.gazeY * 0.6}
                    r={14 * pose.pupilScale}
                    fill="#040914"
                    opacity="0.78"
                  />
                  {/* Glossy Catchlights */}
                  <circle cx="89" cy="86" r="7" fill="#FFFFFF" opacity="0.92" />
                  <circle cx="114" cy="118" r="3.2" fill="#FFFFFF" opacity="0.65" />
                  {/* Upper Eyelid Shutter */}
                  <rect
                    ref={leftLidRectRef}
                    x="62"
                    y="60"
                    width="80"
                    height={compact ? pose.leftEyelid * 90 : 0}
                    fill="#02050c"
                  />
                </g>

                {/* Right Eye with Independent Eyelid Shutter */}
                <g ref={rightEyeGroupRef} clipPath={`url(#${rightClipId})`}>
                  <rect
                    x="182"
                    y="64"
                    width="72"
                    height="80"
                    rx="34"
                    fill={`url(#${eyeGradId})`}
                    opacity={isMuted ? 0.5 : 0.96}
                  />
                  <circle
                    ref={rightPupilRef}
                    cx={218 + pose.gazeX * 0.6}
                    cy={104 + pose.gazeY * 0.6}
                    r={14 * pose.pupilScale}
                    fill="#040914"
                    opacity="0.78"
                  />
                  <circle cx="205" cy="86" r="7" fill="#FFFFFF" opacity="0.92" />
                  <circle cx="230" cy="118" r="3.2" fill="#FFFFFF" opacity="0.65" />
                  <rect
                    ref={rightLidRectRef}
                    x="178"
                    y="60"
                    width="80"
                    height={compact ? pose.rightEyelid * 90 : 0}
                    fill="#02050c"
                  />
                </g>
              </>
            )}
          </g>

          {/* Animated Mouth + Lip-Sync Cavity + Listening Sound Wave */}
          <g filter={`url(#${glowFilterId})`}>
            <path
              ref={mouthPathRef}
              d={staticMouthD}
              fill={pose.mouthOpenHeight > 3 ? '#07111f' : 'none'}
              stroke={`url(#${mouthGradId})`}
              strokeWidth={pose.mouthStrokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              ref={mouthCavityRef}
              d=""
              fill="none"
              stroke={effectivePrimary}
              strokeWidth="4"
              strokeLinecap="round"
              opacity="0"
            />

            {/* Subtle real-mic Sound-Wave Animation while LISTENING */}
            <g
              ref={waveBarsRef}
              stroke={`url(#${mouthGradId})`}
              strokeWidth="6.5"
              strokeLinecap="round"
              opacity={activeState === 'LISTENING' ? 1 : 0}
            >
              {[124, 142, 160, 178, 196].map((x, idx) => (
                <line
                  key={x}
                  ref={(el) => {
                    waveLinesRef.current[idx] = el;
                  }}
                  x1={x}
                  y1={178 - (idx === 2 ? 12 : idx === 1 || idx === 3 ? 8 : 4)}
                  x2={x}
                  y2={178 + (idx === 2 ? 12 : idx === 1 || idx === 3 ? 8 : 4)}
                />
              ))}
            </g>
          </g>

          {/* Contextual State Accents */}
          {!compact && pose.accent === 'sparkle' && (
            <g fill="#FFFFFF" className="animate-himazz-sparkle">
              <path d="M 16 108 L 20 116 L 28 120 L 20 124 L 16 132 L 12 124 L 4 120 L 12 116 Z" fill="#00E5FF" />
              <path d="M 304 92 L 308 100 L 316 104 L 308 108 L 304 116 L 300 108 L 292 104 L 300 100 Z" fill="#A855F7" />
              {activeState === 'LAUGHING' && (
                <path d="M 300 160 L 303 166 L 309 169 L 303 172 L 300 178 L 297 172 L 291 169 L 297 166 Z" fill="#00E5FF" />
              )}
            </g>
          )}

          {!compact && pose.accent === 'question' && (
            <text
              x="294"
              y="34"
              fill="#A855F7"
              fontSize="42"
              fontWeight="800"
              fontFamily="Urbanist, sans-serif"
              filter={`url(#${glowFilterId})`}
            >
              ?
            </text>
          )}

          {!compact && pose.accent === 'exclamation' && (
            <text
              x="298"
              y="38"
              fill="#00E5FF"
              fontSize="44"
              fontWeight="800"
              fontFamily="Urbanist, sans-serif"
              filter={`url(#${glowFilterId})`}
            >
              !
            </text>
          )}

          {!compact && pose.accent === 'zzz' && (
            <g fill="#67E8F9" fontFamily="Urbanist, sans-serif" fontWeight="700" className="animate-himazz-zzz">
              <text x="278" y="42" fontSize="20" opacity="0.72">
                z
              </text>
              <text x="296" y="20" fontSize="28" opacity="0.9">
                Z
              </text>
              <text x="314" y="-4" fontSize="20" opacity="0.6" fill="#A855F7">
                z
              </text>
            </g>
          )}

          {!compact && pose.accent === 'sigh' && (
            <circle
              cx="224"
              cy="176"
              r={activeState === 'YAWNING' ? 7 : 5}
              fill="none"
              stroke="#67E8F9"
              strokeWidth="2.5"
              opacity="0.55"
              className="animate-himazz-zzz"
            />
          )}

          {!compact && pose.accent === 'wake' && (
            <g stroke="#00E5FF" strokeWidth="3" strokeLinecap="round" opacity="0.85">
              <line x1="160" y1="-16" x2="160" y2="-2" />
              <line x1="126" y1="-8" x2="134" y2="4" />
              <line x1="194" y1="-8" x2="186" y2="4" />
            </g>
          )}

          {!compact && pose.accent === 'error' && (
            <text
              x="294"
              y="38"
              fill="#F43F5E"
              fontSize="38"
              fontWeight="800"
              fontFamily="Urbanist, sans-serif"
              filter={`url(#${glowFilterId})`}
            >
              !
            </text>
          )}
        </g>
      </svg>
    </WrapperTag>
  );
};
