#include "rois/core/version.hpp"

#include <gtest/gtest.h>

TEST(Version, IsSet)
{
  EXPECT_STRNE(rois::core::VERSION, "");
}
