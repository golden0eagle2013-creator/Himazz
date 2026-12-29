import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AudioLaughterDetector,
  CHARACTER_POSES,
  CHARACTER_STATES,
  characterStateToExpression,
  detectTextReaction,
  expressionToCharacterState,
  getInactivityState,
  INACTIVITY_BORED_MS,
  INACTIVITY_SLEEP_MS,
  INACTIVITY_YAWN_START_MS,
  pickNextLaughVariant,
  resolveCharacterState,
} from '../src/lib/character.ts';

describe('Living AI Character: 14 Emotional States & Distinct Poses', () => {
  it('defines all 14 required emotional states with valid colors and geometry', () => {
    const required = [
      'IDLE',
      'LISTENING',
      'THINKING',
      'SPEAKING',
      'HAPPY',
      'LAUGHING',
      'SURPRISED',
      'CONFUSED',
      'SAD',
      'BORED',
      'YAWNING',
      'SLEEPING',
      'WAKING_UP',
      'ERROR',
    ];
    for (const s of required) {
      assert.ok((CHARACTER_STATES as readonly string[]).includes(s), `Missing state ${s}`);
      const pose = CHARACTER_POSES[s as keyof typeof CHARACTER_POSES];
      assert.ok(pose.primaryColor.startsWith('#'));
      assert.ok(pose.secondaryColor.startsWith('#'));
      assert.ok(pose.labelAr.length > 0);
      assert.ok(pose.labelEn.length > 0);
    }
    // Verify listening visibly moves ears outward compared to idle
    assert.ok(CHARACTER_POSES.LISTENING.leftEarTilt < CHARACTER_POSES.IDLE.leftEarTilt);
    assert.ok(CHARACTER_POSES.LISTENING.rightEarTilt > CHARACTER_POSES.IDLE.rightEarTilt);
    assert.ok(CHARACTER_POSES.LISTENING.leftEarSpread < 0);
    assert.ok(CHARACTER_POSES.LISTENING.rightEarSpread > 0);
    // Verify sleeping closes eyelids and drops ears
    assert.ok(CHARACTER_POSES.SLEEPING.leftEyelid > 0.9);
    assert.ok(CHARACTER_POSES.SLEEPING.earY > CHARACTER_POSES.IDLE.earY);
  });

  it('never repeats the same laugh variant consecutively', () => {
    let prev = pickNextLaughVariant(null, () => 0.1);
    for (let i = 0; i < 12; i++) {
      const next = pickNextLaughVariant(prev, () => (i % 2 === 0 ? 0.0 : 0.99));
      assert.notEqual(next, prev);
      prev = next;
    }
  });

  it('maps between legacy 7 Expression values and 14 character states cleanly', () => {
    assert.equal(expressionToCharacterState('happy'), 'HAPPY');
    assert.equal(expressionToCharacterState('excited'), 'SURPRISED');
    assert.equal(expressionToCharacterState('tired'), 'BORED');
    assert.equal(characterStateToExpression('LAUGHING'), 'happy');
    assert.equal(characterStateToExpression('SLEEPING'), 'tired');
    assert.equal(characterStateToExpression('WAKING_UP'), 'excited');
  });
});

describe('Living AI Character: Centralized Priority Controller', () => {
  it('enforces LISTENING > SPEAKING > THINKING > REACTIONS/ERROR > WAKING_UP > SLEEP/BORED > IDLE', () => {
    assert.equal(
      resolveCharacterState({
        isListening: true,
        isSpeaking: true,
        isThinking: true,
        isError: true,
        reactionState: 'LAUGHING',
        isWakingUp: true,
        inactivityState: 'SLEEPING',
      }),
      'LISTENING'
    );
    assert.equal(
      resolveCharacterState({
        isListening: false,
        isSpeaking: true,
        isThinking: true,
        isError: true,
        reactionState: 'LAUGHING',
        isWakingUp: true,
        inactivityState: 'SLEEPING',
      }),
      'SPEAKING'
    );
    assert.equal(
      resolveCharacterState({
        isListening: false,
        isSpeaking: false,
        isThinking: true,
        isError: true,
        reactionState: 'LAUGHING',
        isWakingUp: true,
        inactivityState: 'SLEEPING',
      }),
      'THINKING'
    );
    assert.equal(
      resolveCharacterState({
        isListening: false,
        isSpeaking: false,
        isThinking: false,
        isError: false,
        reactionState: 'LAUGHING',
        isWakingUp: true,
        inactivityState: 'SLEEPING',
      }),
      'LAUGHING'
    );
    assert.equal(
      resolveCharacterState({
        isListening: false,
        isSpeaking: false,
        isThinking: false,
        isError: false,
        reactionState: null,
        isWakingUp: true,
        inactivityState: 'SLEEPING',
      }),
      'WAKING_UP'
    );
    assert.equal(
      resolveCharacterState({
        isListening: false,
        isSpeaking: false,
        isThinking: false,
        isError: false,
        reactionState: null,
        isWakingUp: false,
        inactivityState: 'SLEEPING',
      }),
      'SLEEPING'
    );
    assert.equal(
      resolveCharacterState({
        isListening: false,
        isSpeaking: false,
        isThinking: false,
        isError: false,
        reactionState: null,
        isWakingUp: false,
        inactivityState: 'IDLE',
      }),
      'IDLE'
    );
  });
});

describe('Living AI Character: Inactivity Timer & Humor/Laughter Detection', () => {
  it('transitions IDLE -> BORED (30s) -> YAWNING (60s+) -> SLEEPING (120s) and blocks while busy', () => {
    assert.equal(getInactivityState(0, { blocked: false }), 'IDLE');
    assert.equal(getInactivityState(INACTIVITY_BORED_MS - 1, { blocked: false }), 'IDLE');
    assert.equal(getInactivityState(INACTIVITY_BORED_MS, { blocked: false }), 'BORED');
    assert.equal(getInactivityState(INACTIVITY_YAWN_START_MS + 1000, { blocked: false, yawningNow: true }), 'YAWNING');
    assert.equal(getInactivityState(INACTIVITY_YAWN_START_MS + 5000, { blocked: false, yawningNow: false }), 'BORED');
    assert.equal(getInactivityState(INACTIVITY_SLEEP_MS, { blocked: false }), 'SLEEPING');
    // Strictly never bored/sleeping while listening/thinking/speaking
    assert.equal(getInactivityState(INACTIVITY_SLEEP_MS + 60_000, { blocked: true, yawningNow: true }), 'IDLE');
  });

  it('detects humor, laughter, and surprise with honest confidence scores', () => {
    const arLaugh = detectTextReaction('هههههه نكتة جامدة أوي 😂');
    assert.ok(arLaugh);
    assert.equal(arLaugh.state, 'LAUGHING');
    assert.ok(arLaugh.confidence >= 0.8);

    const enLaugh = detectTextReaction('Hahaha that was hilarious lol');
    assert.ok(enLaugh);
    assert.equal(enLaugh.state, 'LAUGHING');

    const surprise = detectTextReaction('مستحيل بجد! مش معقول');
    assert.ok(surprise);
    assert.equal(surprise.state, 'SURPRISED');

    assert.equal(detectTextReaction('الساعة كام دلوقتي'), null);
  });

  it('detects rhythmic microphone laughter bursts and ignores steady noise', () => {
    const det = new AudioLaughterDetector();
    // Steady noise stays below burst count
    assert.equal(det.sample(0.6, 0).detected, false);
    assert.equal(det.sample(0.6, 500).detected, false);
    assert.equal(det.sample(0.6, 1000).detected, false);
    det.reset();

    // 3 short laugh syllables (~180ms each) inside 1.5s trigger LAUGHING
    det.sample(0.55, 100);
    det.sample(0.1, 280);
    det.sample(0.6, 450);
    det.sample(0.1, 630);
    det.sample(0.58, 800);
    const result = det.sample(0.1, 980);
    assert.equal(result.detected, true);
    assert.ok(result.confidence >= 0.4 && result.confidence <= 0.8);
  });
});
