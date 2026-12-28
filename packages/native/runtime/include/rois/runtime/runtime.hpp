#ifndef ROIS__RUNTIME__RUNTIME_HPP_
#define ROIS__RUNTIME__RUNTIME_HPP_

#include <memory>

namespace rois::runtime
{
class Runtime
{
public:
  explicit Runtime();
  ~Runtime();
  Runtime(const Runtime &) = delete;
  Runtime & operator=(const Runtime &) = delete;

  void start();
  void stop();

  struct Impl;
  Impl & impl();

private:
  std::unique_ptr<Impl> impl_;
  void spin();
  void teardown();
};
}  // namespace rois::runtime

#endif  // ROIS__RUNTIME__RUNTIME_HPP_
