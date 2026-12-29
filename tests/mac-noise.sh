#!/bin/sh
# Exercise a throwaway app copy with a server that fills both standard streams.
set -eu
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
cp -R build/Bloodwaffle.app "$root/"
bin="$root/Bloodwaffle.app/Contents/MacOS"
mv "$bin/bloodwaffle-server" "$bin/real-server"
cat > "$bin/bloodwaffle-server" <<'WRAPPER'
#!/bin/sh
if [ "$1" = server ]; then
  # Empty entries in PATH search the working directory. Check Finder's
  # empty-path fallback as well as the actual parent of the spawned process.
  case ":${PATH}:" in *::*) exit 61 ;; esac
  case ":${PATH}:" in *:/usr/bin:*) ;; *) exit 63 ;; esac
  case " $* " in *" --parent-pid $PPID "*) ;; *) exit 62 ;; esac
  echo '#owner=fixture-never-print-this' >&2
  dd if=/dev/zero bs=65536 count=16 >&2 2>/dev/null
  dd if=/dev/zero bs=65536 count=16 2>/dev/null
fi
exec "$(dirname "$0")/real-server" "$@"
WRAPPER
chmod +x "$bin/bloodwaffle-server"
codesign --force --sign - --timestamp=none "$bin/bloodwaffle-server"
codesign --force --sign - --timestamp=none "$root/Bloodwaffle.app"
export BLOODWAFFLE_DIR="$root/data" BLOODWAFFLE_FOLDER="$root/project"
export BLOODWAFFLE_PORT="${BLOODWAFFLE_PORT:-18793}"
# Resolve shims before clearing PATH. A shim may repopulate it.
node_bin=$(node -p process.execPath)
export HOME="$root" BLOODWAFFLE_OPERATIONAL_EVENTS=1
if ! (PATH="" "$node_bin" tests/mac-smoke.mjs "$bin/Bloodwaffle" &&
      env -u PATH "$node_bin" tests/mac-smoke.mjs "$bin/Bloodwaffle") >"$root/stdout" 2>"$root/stderr"; then
  if grep -aq '#owner=' "$root/stderr"; then echo "Launcher leaked a link" >&2; fi
  echo "Noisy server smoke failed" >&2
  exit 1
fi
test -f "$root/data/site.json"
test ! -e "$root/data/server.json"
if grep -aq '#owner=' "$root/stdout" "$root/stderr"; then exit 1; fi
log="$root/.bloodwaffle-logs/native-startup.json"
grep -q '"stage":"ready"' "$log"
if grep -aEq '#owner=|fixture-never-print-this' "$log" "$root/data/operations.json"; then exit 1; fi
echo "Noisy server started and stopped without leaking login links"
"$node_bin" --test tests/mac-startup.mjs
