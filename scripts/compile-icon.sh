#!/bin/sh
set -eu
xcrun actool --compile "$1" --platform macosx --minimum-deployment-target "${MACOSX_DEPLOYMENT_TARGET:-26.0}" \
  --app-icon Bloodwaffle --output-partial-info-plist "$1/Info.plist" mac/Bloodwaffle.icon
