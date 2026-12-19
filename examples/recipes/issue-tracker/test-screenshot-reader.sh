#!/bin/sh
# Reject escapes, special files, hardlinks and oversized files without partial output.
set -eu
bin=$1
t=$(mktemp -d)
t=$(cd "$t" && pwd -P)
trap 'rm -rf "$t"' EXIT
mkdir -p "$t/root/sub" "$t/out"
printf 'image\n\n' > "$t/root/sub/image"
printf secret > "$t/out/secret"
ln -s "$t/out" "$t/root/link"
ln -s "$t/out/secret" "$t/root/sub/link"
mkfifo "$t/root/fifo"
ln "$t/out/secret" "$t/root/sub/hard"
dd if=/dev/zero of="$t/root/limit" bs=1048576 count=20 2>/dev/null
cp "$t/root/limit" "$t/root/large"
printf x >> "$t/root/large"
# Node is already required by the project; unlike timeout(1), it is available on macOS too.
run_reader() {
  node -e '
    const { spawnSync } = require("node:child_process");
    const result = spawnSync(process.argv[1], process.argv.slice(2), {
      stdio: ["ignore", "inherit", "ignore"], timeout: 3000, killSignal: "SIGKILL"
    });
    if (result.error || result.status === null) process.exit(124);
    process.exit(result.status);
  ' "$bin" "${2:-$t/root}" "$1" > "$t/result"
}
run_reader sub/image
cmp -s "$t/root/sub/image" "$t/result" || { echo 'reader returned different bytes for sub/image'; exit 1; }
run_reader limit
cmp -s "$t/root/limit" "$t/result" || { echo 'reader returned different bytes for limit'; exit 1; }
ln -s "$t/root" "$t/root-alias"
if run_reader image "$t/root-alias/sub"; then
  echo 'accepted a symlink in the root path'; exit 1
else
  status=$?
fi
if [ "$status" -ne 1 ]; then echo "unexpected reader status for root path: $status"; exit 1; fi
test ! -s "$t/result" || { echo 'partial output for root path'; exit 1; }
for name in ../out/secret sub/../sub/image /etc/passwd sub//image sub/ sub/. link/secret sub/link fifo sub sub/hard large; do
  if run_reader "$name"; then echo "accepted $name"; exit 1; else status=$?; fi
  if [ "$status" -ne 1 ]; then echo "unexpected reader status for $name: $status"; exit 1; fi
  test ! -s "$t/result" || { echo "partial output $name"; exit 1; }
done
echo 'reader checks passed'
