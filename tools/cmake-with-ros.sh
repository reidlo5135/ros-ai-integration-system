#!/bin/sh
# CMake for VS Code CMake Tools ("cmake.cmakePath").
exec "$(dirname "$0")/with-ros.sh" cmake "$@"
