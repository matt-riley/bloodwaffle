#!/bin/sh
# Optional regeneration from web/icon.svg with ImageMagick and macOS iconutil.
set -eu
icons=build/Bloodwaffle.iconset
mkdir -p "$icons"
for size in 16 32 128 256 512; do
  magick -background none web/icon.svg -resize "${size}x${size}" "PNG32:$icons/icon_${size}x${size}.png"
  double=$((size * 2))
  magick -background none web/icon.svg -resize "${double}x${double}" "PNG32:$icons/icon_${size}x${size}@2x.png"
done
iconutil -c icns "$icons" -o mac/Bloodwaffle.icns
