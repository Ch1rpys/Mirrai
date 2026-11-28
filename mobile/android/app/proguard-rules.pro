# The shell's release build currently does not run R8 (`isMinifyEnabled = false`
# in app/build.gradle.kts), so there are no keep rules to write yet. This file
# is the conventional place for them if shrinking is ever turned on; the shell
# is small enough that it should not need any.
