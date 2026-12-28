#!/bin/sh
# Use Homebrew's own install and metadata helpers in an isolated keg. Never
# install into the active Cellar or replace an app in /Applications.
set -eu
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir "$root/extracted" "$root/Applications"
tar -xzf "dist/bloodwaffle_$TARGET.tar.gz" -C "$root/extracted"
mv "$root/extracted/Bloodwaffle.app" "$root/Applications/"
stage="$root/extracted"
keg="$root/Cellar/bloodwaffle/$(cat version.txt)"
(cd "$root" && HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ANALYTICS=1 HOMEBREW_DEVELOPER=1 brew ruby -e '
  stage = Pathname.pwd/"extracted"
  keg = Pathname.pwd/"Cellar/bloodwaffle"/(stage/"version.txt").read.strip
  (keg/"bin").install(stage/"bloodwaffle")
  keg.install_metafiles(stage)
')
app="$root/Applications/Bloodwaffle.app"
codesign --verify --deep --strict "$app"
test "$("$keg/bin/bloodwaffle" --version)" = "bloodwaffle $(cat version.txt)"
cmp LICENSE "$keg/LICENSE"
cmp "$keg/NOTICE.txt" "$app/Contents/Resources/NOTICE.txt"
for path in "$keg/LICENSE" "$stage"/notices/*; do
  grep -Fqx -e "----- ${path##*/} -----" "$keg/NOTICE.txt"
done
echo "CLI keg and app retained the release notices"
