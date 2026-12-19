# Experimental screenshot reader primitive

This source is **not wired into the recipe**. Existing screenshot capture and owner verification still use pathname-based reads and retain their known containment race. Do not treat this primitive as a fix or install it for production use yet. Existing cards retain their current behavior.

For a local, disposable check on macOS, from the repository root:

```sh
tmp=$(mktemp -d)
clang -std=c11 -Wall -Wextra -Werror examples/recipes/issue-tracker/screenshot-reader.c -o "$tmp/reader"
sh examples/recipes/issue-tracker/test-screenshot-reader.sh "$tmp/reader"
rm -rf "$tmp"
```

The executable accepts an absolute trusted root and a relative file name. It emits the complete file only after reading at most 20 MiB; callers must discard all output on any nonzero exit. It rejects empty, dot and dot-dot components, symbolic links, non-regular or empty files, different devices, and files with more than one hard link at the time of `fstat`.

This is not a sandbox. The root path and all its ancestors must be trusted and stable, and untrusted actors must not rename opened directories outside the root, create or change mounts (including same-device mounts), create hard links or mutate the file while it is being checked and read. A directory descriptor remains valid after rename, so `openat` alone cannot enforce current ancestry. A link count check does not prove where a file originated or prevent a concurrent hard-link change. A successful read is not an immutable snapshot. The eventual integration must establish these preconditions or use stronger OS isolation, validate PNG bytes and digest, and fail closed. Do not pass secrets or an ambient privileged environment to the helper.

No build or installation happens automatically. A future opt-in integration must use an explicitly installed and trusted absolute helper path in both receiver and owner configuration, with no shell or pathname-read fallback; that integration and its tests remain outstanding.
