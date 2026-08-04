import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "localhost:3000";
  const protocol = requestHeaders.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const base = new URL(`${protocol}://${host}`);
  const ogImage = new URL("/og.png", base).toString();
  return {
    metadataBase: base,
    title: "咱家开饭｜离线家庭点餐与菜谱",
    description: "不用登录、不上传家庭数据，面对面扫码点餐，随手记录家里的拿手菜。",
    applicationName: "咱家开饭",
    manifest: "/manifest.webmanifest",
    appleWebApp: {
      capable: true,
      statusBarStyle: "default",
      title: "咱家开饭",
    },
    formatDetection: { telephone: false },
    icons: {
      icon: [
        { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
        { url: "/icon-512.png", type: "image/png", sizes: "512x512" },
      ],
      apple: [{ url: "/icon-192.png", sizes: "192x192", type: "image/png" }],
    },
    openGraph: {
      type: "website",
      title: "咱家开饭",
      description: "今天吃什么，全家面对面扫码来点菜。",
      siteName: "咱家开饭",
      locale: "zh_CN",
      images: [{ url: ogImage, width: 1731, height: 909, alt: "咱家开饭——今天吃什么，全家扫码来点菜" }],
    },
    twitter: {
      card: "summary_large_image",
      title: "咱家开饭",
      description: "今天吃什么，全家面对面扫码来点菜。",
      images: [ogImage],
    },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#fffdf7",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
