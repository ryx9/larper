const fs = require("fs");
const path = require("path");
const { withDangerousMod } = require("@expo/config-plugins");

const BEGIN_MARKER = "# BEGIN LARPer R8 release keep rules";
const END_MARKER = "# END LARPer R8 release keep rules";

const LARPER_PROGUARD_BLOCK = `${BEGIN_MARKER}
# Room / WorkManager instantiates generated *Database_Impl classes (e.g. WorkDatabase_Impl)
# via reflection; androidx.room:room-runtime omits <init>() so R8 full mode strips it.
-keep class * extends androidx.room.RoomDatabase {
  <init>();
}
-keepclassmembers class * extends androidx.room.RoomDatabase {
  <init>();
}

# expo-task-manager / expo-background-task look up ExpoModulesPackageList via reflection
# inside WorkManager background workers.
-keep class expo.modules.ExpoModulesPackageList {
  *;
}
-keep class expo.modules.ExpoModulesPackageList$Companion {
  *;
}
-keep class expo.modules.adapters.react.apploader.RNHeadlessAppLoader {
  *;
}
-keep class expo.modules.backgroundtask.BackgroundTaskWork {
  *;
}
${END_MARKER}`;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const withReleaseProguardRules = (config) => {
  return withDangerousMod(config, [
    "android",
    async (cfg) => {
      const proguardPath = path.join(
        cfg.modRequest.platformProjectRoot,
        "app/proguard-rules.pro"
      );
      const existing = fs.existsSync(proguardPath)
        ? fs.readFileSync(proguardPath, "utf8")
        : "";

      const blockRegex = new RegExp(
        `${escapeRegExp(BEGIN_MARKER)}[\\s\\S]*?${escapeRegExp(END_MARKER)}\\n?`,
        "m"
      );
      const cleaned = existing.replace(blockRegex, "").trimEnd();
      const next = cleaned
        ? `${cleaned}\n\n${LARPER_PROGUARD_BLOCK}\n`
        : `${LARPER_PROGUARD_BLOCK}\n`;

      fs.writeFileSync(proguardPath, next, "utf8");
      return cfg;
    },
  ]);
};

module.exports = withReleaseProguardRules;
