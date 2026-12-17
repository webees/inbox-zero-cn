import { DownloadIcon } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import { notFound } from "next/navigation";
import { CopyButton } from "@/app/(landing)/brand/CopyButton";
import { FinalCTA } from "@/app/(landing)/home/FinalCTA";
import { Footer } from "@/app/(landing)/home/Footer";
import { Logo } from "@/components/Logo";
import { BlogHeader } from "@/components/layouts/BlogLayout";
import { Button } from "@/components/new-landing/common/Button";
import {
  PageHeading,
  Paragraph,
} from "@/components/new-landing/common/Typography";
import { env } from "@/env";
import { cn } from "@/utils";
import { getBrandTitle, HAS_BRAND_KIT } from "@/utils/branding";
import { LandingLinguiProvider } from "@/providers/LandingLinguiProvider";
import { initLandingLingui } from "@/utils/i18n/server";

// 根布局会读取落地页语言请求头，导致跳过预渲染。
// 此 URL 为英文且不依赖请求数据。
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: getBrandTitle("品牌套件"),
  description: "用于一致呈现 Inbox Zero 品牌的标志、颜色和指南。",
  alternates: { canonical: "/brand" },
};

const BOILERPLATE =
  "Inbox Zero 是一款开源 AI 邮件助手，也是 Superhuman 的替代方案。它可以整理你的收件箱、用你的语气起草回复，并借助完整的 Gmail 和 Outlook 邮件客户端，快速帮助你实现收件箱清零。";

const SCREENSHOT_SRC = "/images/new-landing/inbox-zero-mail.webp";

const logos: {
  name: string;
  theme: "dark" | "light";
  preview: React.ReactNode;
  downloads: { label: string; href: string }[];
}[] = [
  {
    name: "深色背景文字标志",
    theme: "dark",
    preview: <Logo className="h-7 w-auto text-white" />,
    downloads: [
      { label: ".svg", href: "/brand/inbox-zero-wordmark-light.svg" },
      { label: ".png", href: "/brand/inbox-zero-wordmark-light.png" },
    ],
  },
  {
    name: "Wordmark on light",
    theme: "light",
    preview: <Logo className="h-7 w-auto text-gray-900" />,
    downloads: [
      { label: ".svg", href: "/brand/inbox-zero-wordmark-dark.svg" },
      { label: ".png", href: "/brand/inbox-zero-wordmark-dark.png" },
    ],
  },
  {
    name: "深色背景应用图标",
    theme: "dark",
    preview: <AppIcon size={88} />,
    downloads: [{ label: ".png", href: "/brand/inbox-zero-icon.png" }],
  },
  {
    name: "浅色背景应用图标",
    theme: "light",
    preview: <AppIcon size={88} />,
    downloads: [{ label: ".png", href: "/brand/inbox-zero-icon.png" }],
  },
];

const colors = [
  { name: "天蓝色", hex: "#67B0F2" },
  { name: "Inbox 蓝", hex: "#3478F6" },
  { name: "墨色", hex: "#111827" },
  { name: "白色", hex: "#FFFFFF" },
];

export default function BrandPage() {
  if (!HAS_BRAND_KIT) notFound();
  // The shared landing sections (CTA, footer) are translated components.
  initLandingLingui("en");

  return (
    <LandingLinguiProvider locale="en">
      <BlogHeader />

      <div className="mx-auto max-w-4xl px-6 pb-24">
        <div className="flex flex-col items-center pt-20 text-center">
          <AppIcon size={112} />
          <div className="mt-6">
            <PageHeading>品牌套件</PageHeading>
          </div>
          <Paragraph className="mt-4" size="lg">
            用于一致呈现 Inbox Zero 品牌的指南和素材。
          </Paragraph>
          <div className="mt-8">
            <Button size="lg" asChild>
              <a href="/brand/inbox-zero-brand-assets.zip" download>
                下载全部素材
              </a>
            </Button>
          </div>
        </div>

        <BrandSection title="命名">
          <BrandText>
            “Inbox Zero”
            是品牌名称，始终由两个单词组成，且每个单词都以大写字母开头。
          </BrandText>
          <BrandText>
            不应写成“InboxZero”、“Inbox-Zero”、“inbox zero”或任何其他变体。
          </BrandText>
        </BrandSection>

        <BrandSection title="标志">
          <BrandText>
            空间允许时请使用文字标志，空间紧凑时请使用应用图标。请勿以任何方式修改这些文件。
          </BrandText>
          <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2">
            {logos.map((logo) => (
              <div
                key={logo.name}
                className={cn(
                  "group relative flex h-48 items-center justify-center rounded-2xl border",
                  logo.theme === "dark"
                    ? "border-gray-800 bg-gray-950"
                    : "border-gray-200 bg-gray-50",
                )}
              >
                <span className="sr-only">{logo.name}</span>
                {logo.preview}
                <div className="absolute right-3 bottom-3 flex gap-2 transition-opacity [@media(hover:hover)]:opacity-0 group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100">
                  {logo.downloads.map((download) => (
                    <a
                      key={download.label}
                      href={download.href}
                      download
                      aria-label={`下载 ${logo.name}（${download.label}）`}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium text-xs",
                        logo.theme === "dark"
                          ? "bg-white/10 text-white hover:bg-white/20"
                          : "bg-gray-900/5 text-gray-700 hover:bg-gray-900/10",
                      )}
                    >
                      <DownloadIcon className="size-3" />
                      {download.label}
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </BrandSection>

        <BrandSection title="颜色">
          <BrandText>
            我们的蓝色取自应用图标渐变。请搭配墨色和白色使用。
          </BrandText>
          <div className="mt-6 grid grid-cols-2 gap-6 sm:grid-cols-4">
            {colors.map((color) => (
              <div key={color.hex}>
                <div
                  className="h-24 rounded-2xl border border-gray-200"
                  style={{ backgroundColor: color.hex }}
                />
                <div className="mt-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-gray-900 text-sm">
                      {color.name}
                    </div>
                    <div className="font-mono text-gray-500 text-xs">
                      {color.hex}
                    </div>
                  </div>
                  <CopyButton
                    value={color.hex}
                    label={`复制 ${color.name} 十六进制值`}
                    iconOnly
                  />
                </div>
              </div>
            ))}
          </div>
        </BrandSection>

        <BrandSection title="截图">
          <BrandText>
            展示 Inbox Zero
            时请使用这张产品截图。它使用演示数据，不会显示真实收件箱。
          </BrandText>
          <a
            href={SCREENSHOT_SRC}
            download="inbox-zero-screenshot.webp"
            className="mt-6 block overflow-hidden rounded-2xl border border-gray-200"
          >
            <Image
              src={SCREENSHOT_SRC}
              alt="桌面端和移动端的 Inbox Zero 邮件界面"
              width={2540}
              height={1520}
              className="h-auto w-full"
            />
          </a>
        </BrandSection>

        <BrandSection title="简介">
          <BrandText>撰写关于我们的介绍时，请使用以下简介。</BrandText>
          <div className="mt-4 flex flex-col items-start gap-4 rounded-2xl border border-gray-200 p-6">
            <Paragraph color="dark">{BOILERPLATE}</Paragraph>
            <CopyButton value={BOILERPLATE} label="复制文本" />
          </div>
        </BrandSection>

        <BrandSection title="问题">
          <BrandText>
            如需更多素材，或对 Inbox Zero 品牌的使用有疑问，请{" "}
            <a
              href={`mailto:${env.NEXT_PUBLIC_SUPPORT_EMAIL}`}
              className="font-medium text-gray-900 underline underline-offset-4"
            >
              联系我们
            </a>{" "}
            。
          </BrandText>
        </BrandSection>
      </div>

      <FinalCTA />
      <Footer />
    </LandingLinguiProvider>
  );
}

function BrandSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-20">
      <h2 className="font-title text-2xl text-gray-900">{title}</h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function BrandText({ children }: { children: React.ReactNode }) {
  return (
    <Paragraph color="gray-500" className="mt-2 first:mt-0">
      {children}
    </Paragraph>
  );
}

function AppIcon({ size }: { size: number }) {
  return (
    <Image
      src="/brand/inbox-zero-icon.png"
      alt="Inbox Zero app icon"
      width={size}
      height={size}
    />
  );
}
