import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.jiafan.offline",
  appName: "咱家开饭",
  webDir: "dist-mobile",
  server: {
    androidScheme: "https",
  },
  android: {
    backgroundColor: "#fffdf7",
    allowMixedContent: false,
  },
};

export default config;

