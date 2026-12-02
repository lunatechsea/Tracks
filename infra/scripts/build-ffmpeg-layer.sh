#!/usr/bin/env bash
# Build the ffmpeg/ffprobe Lambda layer for the processor.
#
# Compiles the official FFmpeg release from source inside an Amazon Linux
# 2023 arm64 container (the nodejs24.x runtime's OS), with only what Tracks
# needs: WAV/AIFF/FLAC/MP3/AAC/ALAC in, AAC .m4a out. No external libraries
# and no GPL components, so the result is LGPL and depends only on glibc.
#
# Output: build/layers/ffmpeg/bin/{ffmpeg,ffprobe}, which 35-processor
# packages as a layer (mounted at /opt in the Lambda).
#
# Needs a running Docker-compatible daemon (e.g. `colima start`). The
# source tarball's SHA-256 is pinned below; it was checked against the
# FFmpeg release signing key (FCF9 86EA 15E6 E293 A564 4F10 B432 2F04
# D676 58D8) when the version was chosen.
#
# Usage: infra/scripts/build-ffmpeg-layer.sh [--force]
set -euo pipefail

FFMPEG_VERSION="9.0.3"
FFMPEG_SHA256="ca9648b3add91f598ae8fecdddc18d8e58adc210efff22fd14a3ed39664aa7da"
IMAGE="public.ecr.aws/amazonlinux/amazonlinux:2023"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC_DIR="$REPO_ROOT/build/src"
OUT_DIR="$REPO_ROOT/build/layers/ffmpeg"
TARBALL="ffmpeg-${FFMPEG_VERSION}.tar.xz"

if [[ -f "$OUT_DIR/VERSION" && "$(cat "$OUT_DIR/VERSION")" == "$FFMPEG_VERSION" && "${1:-}" != "--force" ]]; then
  echo "OK: ffmpeg ${FFMPEG_VERSION} layer already built in build/layers/ffmpeg (pass --force to rebuild)"
  exit 0
fi

mkdir -p "$SRC_DIR"
if [[ ! -f "$SRC_DIR/$TARBALL" ]]; then
  echo "==> downloading ${TARBALL} from ffmpeg.org"
  curl -sSfL -o "$SRC_DIR/$TARBALL" "https://ffmpeg.org/releases/${TARBALL}"
fi
echo "${FFMPEG_SHA256}  $SRC_DIR/$TARBALL" | shasum -a 256 -c - >/dev/null \
  || { echo "error: ${TARBALL} checksum mismatch" >&2; exit 1; }
echo "OK: ${TARBALL} checksum OK"

rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"

echo "==> compiling in ${IMAGE} (linux/arm64); this takes a while"
docker run --rm --platform linux/arm64 \
  -v "$SRC_DIR:/src:ro" -v "$OUT_DIR:/out" \
  -e FFMPEG_VERSION="$FFMPEG_VERSION" \
  "$IMAGE" bash -euo pipefail -c '
    dnf install -y -q gcc make tar xz diffutils binutils python3 >/dev/null
    mkdir /build && tar -xJf "/src/ffmpeg-${FFMPEG_VERSION}.tar.xz" -C /build
    cd "/build/ffmpeg-${FFMPEG_VERSION}"
    ./configure \
      --prefix=/opt \
      --disable-everything --disable-autodetect \
      --disable-doc --disable-debug --disable-ffplay --disable-network \
      --disable-avdevice --disable-swscale \
      --enable-ffmpeg --enable-ffprobe \
      --enable-protocol=file,pipe \
      --enable-demuxer=wav,w64,aiff,flac,mp3,mov,aac \
      --enable-decoder="pcm_*,flac,mp3,mp3float,aac,aac_fixed,alac" \
      --enable-parser=aac,flac,mpegaudio \
      --enable-encoder=aac \
      --enable-muxer=ipod,mp4,null \
      --enable-filter=aresample,aformat,anull,abuffer,abuffersink,atrim \
      >/dev/null
    make -j"$(nproc)" >/dev/null
    install -D -m 0755 ffmpeg /out/bin/ffmpeg
    install -D -m 0755 ffprobe /out/bin/ffprobe
    strip /out/bin/ffmpeg /out/bin/ffprobe

    # Smoke test: a 2-second 24-bit stereo WAV -> AAC .m4a, then probe it.
    python3 - <<PY
import math, struct, wave
with wave.open("/tmp/t.wav", "wb") as w:
    w.setnchannels(2); w.setsampwidth(3); w.setframerate(96000)
    frames = bytearray()
    for i in range(96000 * 2):
        v = int(0.5 * 8388607 * math.sin(2 * math.pi * 440 * i / 96000))
        b = struct.pack("<i", v)[:3]
        frames += b + b
    w.writeframes(bytes(frames))
PY
    /out/bin/ffmpeg -nostdin -v error -y -i /tmp/t.wav -map 0:a:0 -c:a aac -b:a 256k -ar 48000 -movflags +faststart /tmp/t.m4a
    /out/bin/ffprobe -v error -show_entries format=duration,format_name:stream=codec_name,sample_rate -of compact /tmp/t.m4a
    echo "linked against:"; ldd /out/bin/ffmpeg | sed "s/^/    /"
  '

echo "$FFMPEG_VERSION" > "$OUT_DIR/VERSION"
# Fixed mtimes so `aws cloudformation package` sees the same zip each deploy.
find "$OUT_DIR" -exec touch -t 202001010000 {} +
du -sh "$OUT_DIR/bin"/* | sed 's/^/  /'
echo "OK: built ffmpeg ${FFMPEG_VERSION} layer in build/layers/ffmpeg"
