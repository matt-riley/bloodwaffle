#!/bin/sh
set -eu
xcrun actool --compile "$1" --platform macosx --minimum-deployment-target 15.0 \
  --app-icon Bloodwaffle --output-partial-info-plist "$1/Info.plist" mac/Bloodwaffle.icon
