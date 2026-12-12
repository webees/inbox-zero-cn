import type { Metadata } from "next";
import Link from "next/link";
import { SectionDescription, TypographyH3 } from "@/components/Typography";
import { Footer } from "@/app/(landing)/home/Footer";
import { FinalCTA } from "@/app/(landing)/home/FinalCTA";
import { CardBasic } from "@/components/ui/card";
import {
  PageHeading,
  Paragraph,
} from "@/components/new-landing/common/Typography";
import { Button } from "@/components/new-landing/common/Button";
import { BlogHeader } from "@/components/layouts/BlogLayout";
import { getBrandTitle } from "@/utils/branding";
import { LandingLinguiProvider } from "@/providers/LandingLinguiProvider";
import { initLandingLingui } from "@/utils/i18n/server";

// 根布局会读取落地页的 locale 请求头，这会跳过预渲染。
// 此 URL 为中文且不含请求数据。
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: getBrandTitle("开源伙伴"),
  description: "其他值得关注的开源项目",
  alternates: { canonical: "/oss-friends" },
};

type OSSFriend = {
  href: string;
  name: string;
  description: string;
};

export default async function OSSFriendsPage() {
  try {
    const res = await fetch("https://formbricks.com/api/oss-friends");
    const data: { data: OSSFriend[] } = await res.json();

    // 共享的落地页区块（CTA、页脚）是已翻译的组件。
    initLandingLingui("en");

    return (
      <LandingLinguiProvider locale="en">
        <BlogHeader />

        <div className="mx-auto mt-20 max-w-6xl pb-10">
          <div className="text-center">
            <PageHeading>开源伙伴</PageHeading>
            <Paragraph className="mt-4">其他值得关注的开源项目</Paragraph>
          </div>
          <div className="mt-20 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {data.data?.map((friend) => (
              <CardBasic key={friend.name}>
                <TypographyH3>
                  <Link href={friend.href}>{friend.name}</Link>
                </TypographyH3>
                <SectionDescription className="mt-4">
                  {friend.description}
                </SectionDescription>
                <div className="mt-4">
                  <Button asChild>
                    <Link href={friend.href} target="_blank">
                      了解更多
                    </Link>
                  </Button>
                </div>
              </CardBasic>
            ))}
          </div>
        </div>

        <FinalCTA />
        <Footer />
      </LandingLinguiProvider>
    );
  } catch (error) {
    console.error(error);
    return <div>加载开源伙伴时出错</div>;
  }
}
