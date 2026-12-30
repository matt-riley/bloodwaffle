#!/bin/sh
set -eu
# The asset compiler service can retain the working directory of a previous build.
output=$(cd "$1" && pwd -P)
xcrun actool --compile "$output" --platform macosx --minimum-deployment-target "${MACOSX_DEPLOYMENT_TARGET:-26.0}" \
  --app-icon Bloodwaffle --output-partial-info-plist "$output/Info.plist" "$(pwd -P)/mac/Bloodwaffle.icon"
