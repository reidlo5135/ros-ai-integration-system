#include "rais/core/version.hpp"

#include <gtest/gtest.h>

TEST(Version, IsSet)
{
  EXPECT_STRNE(rais::core::VERSION, "");
}
