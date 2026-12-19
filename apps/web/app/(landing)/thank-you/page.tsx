import { Button } from "@/components/Button";
import { PageHeading, TypographyP } from "@/components/Typography";
import { BasicLayout } from "@/components/layouts/BasicLayout";
import { CardBasic } from "@/components/ui/card";

// The root layout reads the landing locale header, which would skip prerender.
// 这个 URL 是英文页面，且不含请求数据。
export const dynamic = "force-static";

// same component as not-found
export default function ThankYouPage() {
  return (
    <BasicLayout>
      <div className="pb-40 pt-60">
        <CardBasic className="mx-auto max-w-xl text-center">
          <PageHeading>谢谢！</PageHeading>
          <div className="mt-2">
            <TypographyP>你的高级版购买已成功。感谢你的支持！</TypographyP>
          </div>
          <Button className="mt-4" size="xl" link={{ href: "/setup" }}>
            继续
          </Button>
        </CardBasic>
      </div>
    </BasicLayout>
  );
}
