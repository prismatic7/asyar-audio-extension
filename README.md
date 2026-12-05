# Audio

Sound-design prep from the search bar: inspect a file, resample, encode, measure loudness, fold to mono.

Every command takes one absolute path to an audio file (`.wav`, `.aif`, `.aiff`, `.flac`, `.mp3`, `.m4a`, `.ogg`, `.opus`). Output never overwrites its input: a derived name carries a suffix, and an existing target is refused.

| Command | What it does | Argument |
| --- | --- | --- |
| Audio · Inspect | Codec, sample rate, channels, duration and bitrate | `file` — absolute path |
| Audio · WAV 48k | Convert to 48 kHz 24-bit WAV | `file` — absolute path |
| Audio · MP3 | Encode to MP3 VBR q2 | `file` — absolute path |
| Audio · Loudness | Integrated loudness and true peak (EBU R128) | `file` — absolute path |
| Audio · Mono | Fold to mono at 48 kHz 24-bit WAV | `file` — absolute path |

## Permissions

- `shell:spawn` — run `/bin/sh`, `ffmpeg` and `ffprobe`. The FFmpeg binaries live under `/opt/homebrew`, which the launcher does not auto-trust for a direct spawn, so every call is routed through `/bin/sh` with each argument quoted.

## Requires

- `ffmpeg` and `ffprobe` at `/opt/homebrew/bin/` — `brew install ffmpeg`.
