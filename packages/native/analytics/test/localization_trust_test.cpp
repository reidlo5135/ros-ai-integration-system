#include "rais/analytics/localization_trust.hpp"

#include <gtest/gtest.h>

#include <algorithm>
#include <cmath>

#include "rais/core/types.hpp"
#include "test_world.hpp"

using rais::analytics::EvidenceTag;
using rais::analytics::GridMap;
using rais::analytics::judge;
using rais::analytics::LocalizationTrust;
using rais::analytics::make_pose;
using rais::analytics::measure;
using rais::analytics::Pose;
using rais::analytics::ScanEvidence;
using rais::analytics::TrustConfig;
using rais::analytics::TrustEstimator;
using rais::analytics::TrustLevel;
using test_world::DEGREE;

namespace
{
bool has(const LocalizationTrust & trust, EvidenceTag tag)
{
  return std::ranges::count(trust.evidence_tags, tag) == 1;
}

ScanEvidence good()
{
  ScanEvidence evidence;
  evidence.valid = 0.8;
  evidence.fit = 0.9;
  evidence.match_fit = 0.95;
  return evidence;
}

const Pose POSE = make_pose(7.0, 6.0, 0.4);
const Pose SENSOR = make_pose(0.2, 0.0, 0.0);

// A robot that drives along x, with an estimate that may be off.
struct Drive
{
  rais::analytics::OccupancyGrid world{test_world::draw(test_world::BOXES)};
  TrustEstimator estimator;
  double way{0.0};

  Drive()
  {
    estimator.set_map(world);
  }
  LocalizationTrust step(const Pose & error = Pose::Identity(), bool with_odometry = true)
  {
    way += 0.1;
    const Pose truth = make_pose(5.0 + way, 6.0, 0.0);
    const auto scan = test_world::look(world, truth * SENSOR);
    std::optional<Pose> odometry;
    if (with_odometry) {
      odometry = make_pose(way, 1.0, 0.0);  // starts elsewhere
    }
    return estimator.update(scan, truth * error, odometry, SENSOR);
  }
};
}  // namespace

// The cases of the baseline: ros-with-ai, rwa_localization_trust/test/test_trust_rule.py.
TEST(TrustRule, LevelsOfTheBaseline)
{
  EXPECT_EQ(judge(good()).level, TrustLevel::OK);

  auto elsewhere = good();
  elsewhere.fit = 0.4;
  elsewhere.match_offset = 1.0;
  EXPECT_EQ(judge(elsewhere).level, TrustLevel::LOST);
  EXPECT_TRUE(has(judge(elsewhere), EvidenceTag::BETTER_POSE_NEARBY));
  EXPECT_EQ(judge(elsewhere).score, 0.0);

  auto nowhere = good();
  nowhere.fit = 0.1;
  nowhere.match_fit = 0.15;
  EXPECT_TRUE(has(judge(nowhere), EvidenceTag::FITS_NOWHERE));

  auto changed = good();
  changed.unexplained = 0.2;
  EXPECT_EQ(judge(changed).level, TrustLevel::DEGRADED);
  EXPECT_TRUE(has(judge(changed), EvidenceTag::MAP_CHANGED));
  elsewhere.unexplained = 0.2;
  EXPECT_EQ(judge(elsewhere).level, TrustLevel::LOST) << "being lost goes first";

  auto blind = good();
  blind.valid = 0.05;
  EXPECT_EQ(judge(blind).level, TrustLevel::UNKNOWN);
  EXPECT_FALSE(judge(blind).score.has_value());
  EXPECT_FALSE(judge(blind).scan_match_residual_m.has_value());

  auto corridor = good();
  corridor.match_offset = 1.0;
  corridor.fit = 0.93;
  EXPECT_EQ(judge(corridor).level, TrustLevel::OK) << "a flat corridor is not lost";
}

TEST(TrustRule, OneMetreOffIsLost)
{
  const auto world = test_world::draw(test_world::BOXES);
  const GridMap map(world);
  const auto scan = test_world::look(world, POSE);
  EXPECT_EQ(judge(measure(map, scan, POSE)).level, TrustLevel::OK);
  for (int i = 0; i < 8; ++i) {
    const double bearing = i * EIGEN_PI / 4;
    const Pose off = make_pose(7.0 + std::cos(bearing), 6.0 + std::sin(bearing), 0.4);
    EXPECT_EQ(judge(measure(map, scan, off)).level, TrustLevel::LOST) << i;
  }
  for (const double degrees : {-14.0, -9.0, 9.0, 14.0}) {
    const Pose turned = make_pose(7.0, 6.0, 0.4 + degrees * DEGREE);
    EXPECT_EQ(judge(measure(map, scan, turned)).level, TrustLevel::LOST) << degrees;
  }
}

TEST(TrustRule, ARemovedBoxIsAChangeEvenWithASmallError)
{
  const auto map = GridMap(test_world::draw(test_world::BOXES));
  const auto world = test_world::draw({test_world::BOXES[1], test_world::BOXES[2]});
  const auto scan = test_world::look(world, POSE);
  EXPECT_EQ(judge(measure(map, scan, POSE)).level, TrustLevel::DEGRADED);
  const Pose off = make_pose(7.08, 5.95, 0.4 + 2.0 * DEGREE);
  EXPECT_EQ(judge(measure(map, scan, off)).level, TrustLevel::DEGRADED);
}

TEST(TrustRule, ACoarseMapIsFine)
{
  const auto scan = test_world::look(test_world::draw(test_world::BOXES), POSE);
  const Pose off = make_pose(7.03, 6.03, 0.4 + 1.5 * DEGREE);
  for (const double resolution : {0.05, 0.1}) {
    const GridMap map(test_world::draw(test_world::BOXES, resolution));
    EXPECT_EQ(judge(measure(map, scan, off)).level, TrustLevel::OK) << resolution;
  }
}

TEST(TrustEstimator, NeedsAMapAndSomeScans)
{
  TrustEstimator estimator;
  const auto scan = test_world::look(test_world::draw({}), POSE);
  const auto nothing = estimator.update(scan, POSE, POSE, SENSOR);
  EXPECT_EQ(nothing.level, TrustLevel::UNKNOWN);
  EXPECT_TRUE(has(nothing, EvidenceTag::NO_MAP));

  Drive drive;
  EXPECT_EQ(drive.step().level, TrustLevel::UNKNOWN);
  EXPECT_EQ(drive.step().level, TrustLevel::UNKNOWN);
  const auto third = drive.step();
  EXPECT_EQ(third.level, TrustLevel::OK);
  EXPECT_GT(*third.score, 0.9);
  EXPECT_LT(*third.scan_match_residual_m, 0.1);
  EXPECT_TRUE(third.evidence_tags.empty());
}

TEST(TrustEstimator, OneBadScanDoesNotCount)
{
  Drive drive;
  for (int i = 0; i < 4; ++i) {
    drive.step();
  }
  const Pose off = make_pose(1.0, 0.0, 0.0);
  EXPECT_EQ(drive.step(off, false).level, TrustLevel::OK);
  EXPECT_EQ(drive.step(off, false).level, TrustLevel::OK);
  EXPECT_EQ(drive.step(off, false).level, TrustLevel::LOST);
  EXPECT_EQ(drive.step({}, false).level, TrustLevel::LOST);
  EXPECT_EQ(drive.step({}, false).level, TrustLevel::LOST);
  EXPECT_EQ(drive.step({}, false).level, TrustLevel::OK);
}

TEST(TrustEstimator, AJumpOfTheEstimateIsSeenAtOnceAndFades)
{
  Drive drive;
  for (int i = 0; i < 4; ++i) {
    EXPECT_FALSE(has(drive.step(), EvidenceTag::POSE_JUMP));
  }
  const Pose off = make_pose(0.0, 0.6, 0.0);
  const auto jump = drive.step(off);
  EXPECT_EQ(jump.level, TrustLevel::DEGRADED);
  EXPECT_TRUE(has(jump, EvidenceTag::POSE_JUMP));
  EXPECT_LE(*jump.score, 0.5);
  drive.step(off);
  const auto lost = drive.step(off);
  EXPECT_EQ(lost.level, TrustLevel::LOST);
  EXPECT_EQ(lost.score, 0.0);
  // The way back is a jump as well.
  EXPECT_TRUE(has(drive.step(), EvidenceTag::POSE_JUMP));
  LocalizationTrust last;
  for (int i = 0; i < 6; ++i) {
    last = drive.step();
  }
  EXPECT_EQ(last.level, TrustLevel::OK);
  EXPECT_TRUE(last.evidence_tags.empty());
}

TEST(TrustEstimator, SmallCorrectionsAreNoJump)
{
  Drive drive;
  for (int i = 0; i < 12; ++i) {
    const auto trust =
      drive.step(make_pose(i % 2 == 0 ? 0.08 : -0.08, 0.0, 2.0 * DEGREE * (i % 2)));
    EXPECT_FALSE(has(trust, EvidenceTag::POSE_JUMP)) << i;
  }
}

TEST(TrustEstimator, SaysWhenThePosesCannotBeUsed)
{
  Drive drive;
  for (int i = 0; i < 4; ++i) {
    drive.step();
  }
  const auto scan = test_world::look(drive.world, POSE * SENSOR);
  Pose broken = POSE;
  broken.translation().x() = NAN;
  const auto without_odometry = drive.estimator.update(scan, POSE, broken, SENSOR);
  EXPECT_EQ(without_odometry.level, TrustLevel::OK);
  EXPECT_TRUE(has(without_odometry, EvidenceTag::POSE_INVALID));
  const auto without_estimate = drive.estimator.update(scan, broken, POSE, SENSOR);
  EXPECT_EQ(without_estimate.level, TrustLevel::UNKNOWN);
  EXPECT_TRUE(has(without_estimate, EvidenceTag::POSE_INVALID));
}

TEST(TrustEstimator, DoesNotStayOkWhenNothingIsOk)
{
  Drive drive;
  for (int i = 0; i < 4; ++i) {
    drive.step();
  }
  const auto blind = [&] {
    rais::analytics::LaserScan scan;
    scan.ranges.assign(120, INFINITY);
    scan.range_max = 8.0;
    return drive.estimator.update(scan, POSE, std::nullopt, SENSOR).level;
  };
  const Pose off = make_pose(1.0, 0.0, 0.0);
  EXPECT_EQ(drive.step(off, false).level, TrustLevel::OK);
  EXPECT_EQ(blind(), TrustLevel::OK);
  EXPECT_EQ(drive.step(off, false).level, TrustLevel::OK);
  EXPECT_EQ(blind(), TrustLevel::LOST) << "none of the last four was OK";
}

TEST(TrustEstimator, RejectsAWindowThatCannotDecide)
{
  for (const auto & [window, needed] : {std::pair{4u, 0u}, {4u, 5u}, {0u, 0u}}) {
    TrustConfig config;
    config.window = window;
    config.needed = needed;
    EXPECT_THROW(TrustEstimator{config}, rais::core::Error);
  }
}
