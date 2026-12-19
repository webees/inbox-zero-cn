import type { Metadata } from "next";
import { BasicLayout } from "@/components/layouts/BasicLayout";
import {
  Section,
  SectionContent,
} from "@/components/new-landing/common/Section";
import {
  PageHeading,
  Paragraph,
} from "@/components/new-landing/common/Typography";
import { BlurFade } from "@/components/new-landing/common/BlurFade";
import { StoreBadges } from "@/app/(landing)/app/StoreBadges";
import { BRAND_NAME, getBrandTitle } from "@/utils/branding";

// The root layout reads the landing locale header, which would skip prerender.
// 这个 URL 是英文页面，且不含请求数据。
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: getBrandTitle("获取应用"),
  description: `${BRAND_NAME} 现已登陆 iPhone 和 Android。随时随地整理收件箱、撰写回复并实现收件箱清零。`,
  alternates: { canonical: "/app" },
};

export default function AppPage() {
  return (
    <BasicLayout>
      <Section className="mt-10 md:mt-20">
        <PageHeading>{BRAND_NAME} 现已登陆你的手机</PageHeading>
        <BlurFade duration={0.4} delay={0.125 * 2}>
          <Paragraph size="lg" className="mx-auto mt-6 max-w-[640px]">
            你的 AI 邮件助手现已登陆 iPhone 和 Android。随时随地整理收件箱、
            以你的语气撰写回复并实现收件箱清零。
          </Paragraph>
        </BlurFade>
        <SectionContent className="mt-8 md:mt-10">
          <BlurFade duration={0.4} delay={0.125 * 4}>
            <StoreBadges />
          </BlurFade>
          <BlurFade duration={0.4} delay={0.125 * 5}>
            <Paragraph color="light" size="sm" className="mt-5">
              免费下载。
            </Paragraph>
          </BlurFade>
        </SectionContent>
      </Section>
    </BasicLayout>
  );
}
