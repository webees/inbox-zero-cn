import { Suspense } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";

import { Analytics } from "@vercel/analytics/react";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { AxiomWebVitals } from "next-axiom";
import { GoogleTagManager } from "@next/third-parties/google";
import { Analytics as DubAnalytics } from "@dub/analytics/react";
import { Geist } from "next/font/google";
import localFont from "next/font/local";
import "../styles/globals.css";
import { PostHogPageview, PostHogProvider } from "@/providers/PostHogProvider";
import { env } from "@/env";
import { GlobalProviders } from "@/providers/GlobalProviders";
import { UTM } from "@/app/utm";
import { startupImage } from "@/app/startup-image";
import { Toaster } from "@/components/Toast";
import {
  CookieConsentBanner,
  WithCookieConsent,
} from "@/components/CookieConsent";
import { BRAND_NAME } from "@/utils/branding";
import { isIndexingAllowed } from "@/utils/indexing";
import { isMcpServerAvailable } from "@/utils/mcp/config";
import { LANDING_LOCALE_HEADER } from "@/utils/i18n/landing";
import { toLocale } from "@/utils/i18n/locales";
import { SiteJsonLdLocale } from "@/components/SiteJsonLdLocale";
import { buildSiteJsonLd, SITE_DESCRIPTION } from "@/utils/json-ld";

const aeonikFont = localFont({
  src: "../styles/aeonik-medium.woff",
  variable: "--font-title",
  preload: true,
  display: "swap",
});
const geist = Geist({
  subsets: ["latin"],
  variable: "--font-geist",
  display: "swap",
});

const title = `${BRAND_NAME} | Automate and clean your inbox`;
const description = SITE_DESCRIPTION;

const indexingAllowed = isIndexingAllowed(env.NEXT_PUBLIC_BASE_URL);

export const metadata: Metadata = {
  title,
  description,
  openGraph: {
    title,
    description,
    siteName: BRAND_NAME,
    type: "website",
    url: env.NEXT_PUBLIC_BASE_URL,
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    creator: "@inboxzero_ai",
  },
  metadataBase: new URL(env.NEXT_PUBLIC_BASE_URL),
  // issues with robots.txt: https://github.com/vercel/next.js/issues/58615#issuecomment-1852457285
  robots: {
    index: indexingAllowed,
    follow: indexingAllowed,
  },
  // pwa
  applicationName: BRAND_NAME,
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: BRAND_NAME,
    startupImage,
  },
  formatDetection: {
    telephone: false,
  },
  // safe area for iOS PWA
  other: {
    "mobile-web-app-capable": "yes",
    "apple-mobile-web-app-capable": "yes",
    "apple-mobile-web-app-status-bar-style": "white-translucent",
  },
};

export const viewport = {
  themeColor: "#FFF",
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Vercel only serves the /_vercel/* analytics scripts on its own platform;
  // 在其他平台上它们会返回 404，并被严格的 MIME 检查拦截。
  const isVercel = process.env.VERCEL === "1";
  // /de 会在此布局下方重写为 /l/de，因此语言区域通过请求头而不是根参数传入。
  // 英文页面不发送该请求头。
  const locale = toLocale((await headers()).get(LANDING_LOCALE_HEADER));
  const jsonLd = buildSiteJsonLd(locale);

  return (
    <html lang={locale} className="h-full" suppressHydrationWarning>
      <head>
        <link
          rel="alternate"
          type="text/plain"
          href="/llms.txt"
          title={`${BRAND_NAME} 智能体资源`}
        />
        <link
          rel="help"
          href="https://docs.getinboxzero.com/essentials/getting-started"
          title="快速开始"
        />
        {env.NEXT_PUBLIC_EXTERNAL_API_ENABLED && (
          <link
            rel="service-desc"
            type="application/vnd.oai.openapi+json;version=3.1"
            href="/openapi.json"
            title={`${BRAND_NAME} API`}
          />
        )}
        {isMcpServerAvailable() && (
          <link
            rel="service-doc"
            href="https://docs.getinboxzero.com/essentials/mcp"
            title="连接到邮箱 MCP 服务器"
          />
        )}
      </head>
      <body
        className={`h-full ${env.NEXT_PUBLIC_USE_AEONIK_FONT ? aeonikFont.variable : ""} ${geist.variable} font-sans antialiased`}
      >
        <script
          // 在绘制前标记 Mac Electron 外壳，以便应用红绿灯按钮内边距时
          // 不会闪现标志。在浏览器中无副作用。
          // biome-ignore lint/security/noDangerouslySetInnerHtml: static UA check, no user input
          dangerouslySetInnerHTML={{
            __html:
              'if(window.inboxZeroDesktop&&/Mac/i.test(navigator.userAgent))document.documentElement.dataset.macDesktop=""',
          }}
        />
        <script
          id="site-json-ld"
          type="application/ld+json"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON.stringify on controlled object is safe
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(jsonLd),
          }}
        />
        <SiteJsonLdLocale baseUrl={env.NEXT_PUBLIC_BASE_URL} />
        <PostHogProvider>
          <Suspense>
            <PostHogPageview />
          </Suspense>
          <GlobalProviders>
            {children}
            <Toaster />
          </GlobalProviders>
        </PostHogProvider>
        {isVercel && <Analytics />}
        <AxiomWebVitals />
        <UTM />
        {isVercel && <SpeedInsights />}
        <WithCookieConsent>
          {env.NEXT_PUBLIC_DUB_REFER_DOMAIN && (
            <DubAnalytics
              apiHost="/_proxy/dub"
              scriptProps={{ src: "/_proxy/dub/script.js" }}
              domainsConfig={{ refer: env.NEXT_PUBLIC_DUB_REFER_DOMAIN }}
            />
          )}
          {env.NEXT_PUBLIC_GTM_ID ? (
            <GoogleTagManager gtmId={env.NEXT_PUBLIC_GTM_ID} />
          ) : null}
        </WithCookieConsent>
        <CookieConsentBanner />
      </body>
    </html>
  );
}
