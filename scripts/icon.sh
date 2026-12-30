#!/bin/sh
# Regenerate the flat marks and macOS 15 fallback using ImageMagick and iconutil.
set -eu
node scripts/icons.mjs
mkdir -p build
stage="$(mktemp -d build/icon.XXXXXX)"
trap 'rm -rf "$stage"' EXIT
icons="$stage/Bloodwaffle.iconset"
mkdir "$icons"
magick -size 1024x1024 xc:none -fill '#281C27' \
  -draw 'roundrectangle 100,100 923,923 185,185' \
  -background none mac/Bloodwaffle.icon/Assets/Waffle.svg -composite "$stage/legacy.png"
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    pixels=$((size * scale))
    suffix=
    if [ "$scale" = 2 ]; then suffix=@2x; fi
    magick "$stage/legacy.png" -resize "${pixels}x${pixels}" -strip \
      "PNG32:$icons/icon_${size}x${size}${suffix}.png"
  done
done
iconutil -c icns "$icons" -o mac/Bloodwaffle.icns
