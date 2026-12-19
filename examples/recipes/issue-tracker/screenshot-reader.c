/* Optional recipe helper: root must be trusted and its directories must not be
 * renamed or mounted concurrently. See screenshot-reader.md. */
#define _POSIX_C_SOURCE 200809L
#define _DARWIN_C_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define LIMIT (20 * 1024 * 1024)

int main(int argc, char **argv) {
  int dir = -1, file = -1, result = 1;
  char *path = NULL, *component, *next;
  unsigned char *bytes = NULL;
  size_t length = 0, written = 0;
  struct stat root, st;
  if (argc != 3 || argv[1][0] != '/' || !argv[2][0] || argv[2][0] == '/') goto done;
  dir = open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  if (dir < 0) goto done;
  path = strdup(argv[1] + 1);
  if (!path) goto done;
  component = path;
  while (*component) {
    next = strchr(component, '/');
    if (next) *next++ = '\0';
    if (!*component || !strcmp(component, ".") || !strcmp(component, "..") || (next && !*next)) goto done;
    int fd = openat(dir, component, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    if (fd < 0) goto done;
    close(dir);
    dir = fd;
    if (!next) break;
    component = next;
  }
  if (fstat(dir, &root) != 0) goto done;
  free(path);
  path = strdup(argv[2]);
  if (!path) goto done;
  component = path;
  for (;;) {
    next = strchr(component, '/');
    if (next) *next++ = '\0';
    if (!*component || !strcmp(component, ".") || !strcmp(component, "..")) goto done;
    int fd = openat(dir, component, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | (next ? O_DIRECTORY : 0));
    if (fd < 0) goto done;
    if (next) {
      close(dir);
      dir = fd;
      if (fstat(dir, &st) != 0 || st.st_dev != root.st_dev) goto done;
      component = next;
    } else {
      file = fd;
      break;
    }
  }
  if (fstat(file, &st) != 0 || !S_ISREG(st.st_mode) || st.st_dev != root.st_dev || st.st_nlink != 1 ||
      st.st_size <= 0 || st.st_size > LIMIT) goto done;
  bytes = malloc(LIMIT + 1);
  if (!bytes) goto done;
  while (length < LIMIT + 1) {
    ssize_t n = read(file, bytes + length, LIMIT + 1 - length);
    if (n < 0 && errno == EINTR) continue;
    if (n < 0) goto done;
    if (!n) break;
    length += (size_t)n;
  }
  if (!length || length > LIMIT) goto done;
  while (written < length) {
    ssize_t n = write(STDOUT_FILENO, bytes + written, length - written);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) goto done;
    written += (size_t)n;
  }
  result = 0;
done:
  if (file >= 0) close(file);
  if (dir >= 0) close(dir);
  free(path);
  free(bytes);
  return result;
}
