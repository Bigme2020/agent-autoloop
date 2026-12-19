#!/bin/sh
# Reject escapes, special files, hardlinks and oversized files without partial output.
set -eu
bin=$1
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
mkdir -p "$t/root/sub" "$t/out"
printf image > "$t/root/sub/image"
printf secret > "$t/out/secret"
ln -s "$t/out" "$t/root/link"
ln -s "$t/out/secret" "$t/root/sub/link"
mkfifo "$t/root/fifo"
ln "$t/out/secret" "$t/root/sub/hard"
truncate -s 20971521 "$t/root/large"
"$bin" "$t/root" sub/image > "$t/result"
test "$(cat "$t/result")" = image
for name in ../out/secret sub/../sub/image /etc/passwd sub//image sub/ sub/. link/secret sub/link fifo sub sub/hard large; do
  if "$bin" "$t/root" "$name" > "$t/result" 2>/dev/null; then echo "accepted $name"; exit 1; fi
  test ! -s "$t/result" || { echo "partial output $name"; exit 1; }
done
echo 'reader checks passed'
