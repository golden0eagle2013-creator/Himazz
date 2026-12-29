# Bundled Local Arabic TTS Notice & Attribution

Model: `nutuq-tts/piper-ar_JO-kareem-medium-ONNX` (Piper `ar_JO-kareem-medium`, VITS, 22,050 Hz, single male voice, **Jordanian/Levantine-MSA Arabic — NOT Egyptian Arabic**).

Components and Licenses:
- Voice weights (`kareem_fp16.onnx`, `kareem_config.json`): MIT License (`rhasspy/piper-voices` / `nutuq-tts/piper-ar_JO-kareem-medium-ONNX`). Note: the upstream training dataset (`AliMokhammad/arabicttstrain`) does not state a formal license on its repository; review before commercial redistribution.
- Diacritizer (`tashkeel/model.onnx`): MIT License (`mush42/libtashkeel`).
- Browser G2P & `espeak-ng` WASM (`public/espeak/espeak-ng.mjs`, `espeak-ng.wasm`): GPL-3.0-or-later (`OHF-Voice/piper1-gpl`, `espeak-ng/espeak-ng`).
- Runtime wrapper (`nutuq`): Apache-2.0 (with GPL-3.0-or-later G2P modules per `node_modules/nutuq/NOTICE.md`).
- ONNX Runtime Web (`public/ort/`): MIT License (`microsoft/onnxruntime`).

All assets are served locally from `/models/kareem/`, `/ort/`, and `/espeak/` with no CDN or cloud API calls required.
