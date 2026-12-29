// LD_PRELOAD library for the onFailure test. Once the file $RAIS_TEST_FAIL_FILE exists, rcl_wait()
// reports an error, so the executor of the SDK ends with an exception.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdint.h>
#include <stdlib.h>
#include <unistd.h>

int rcl_wait(void * wait_set, int64_t timeout)
{
  const char * file = getenv("RAIS_TEST_FAIL_FILE");
  if (file != NULL && access(file, F_OK) == 0) {
    return 1;  // RCL_RET_ERROR
  }
  // Node loads librcl into a local scope, so RTLD_NEXT would not find it.
  void * rcl = dlopen("librcl.so", RTLD_LAZY | RTLD_NOLOAD);
  int (*real)(void *, int64_t) = (int (*)(void *, int64_t))dlsym(rcl, "rcl_wait");
  const int result = real(wait_set, timeout);
  dlclose(rcl);
  return result;
}
