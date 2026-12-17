import { Column, Link, Row, Section, Text } from "@react-email/components";
import {
  StatsEmailCard,
  StatsEmailLayout,
} from "./components/stats-email-layout";

type SuggestedSender = {
  name: string;
  email: string;
  count: number;
  readPercentage: number;
};

export interface InboxHealthEmailProps {
  baseUrl: string;
  emailAccountId: string;
  senders: SuggestedSender[];
  suggestionCount: number;
  unsubscribeToken: string;
  yearlyEmailsAvoided: number;
}

export default function InboxHealthEmail(props: InboxHealthEmailProps) {
  const {
    baseUrl = "https://www.getinboxzero.com",
    emailAccountId,
    unsubscribeToken,
    suggestionCount,
    yearlyEmailsAvoided,
    senders,
  } = props;

  const bulkUnsubscribePageUrl = `${baseUrl}/${emailAccountId}/bulk-unsubscribe`;
  const selectSuggestedUrl = `${bulkUnsubscribePageUrl}?select=suggested`;
  const senderCountText = getSenderCountText(suggestionCount);
  const hiddenCount = Math.max(suggestionCount - senders.length, 0);

  return (
    <StatsEmailLayout
      baseUrl={baseUrl}
      unsubscribeToken={unsubscribeToken}
      preview={`我们发现您很少阅读的 ${senderCountText}。一键清理。`}
      eyebrow="收件箱健康状况"
      title={`我们发现您很少阅读的 ${senderCountText}`}
      subtitle={
        <>
          退订这些发件人每年可为您减少约{" "}
          <span className="font-semibold text-[#242424]">
            {yearlyEmailsAvoided.toLocaleString("en-US")} 封邮件
          </span>
          。
        </>
      }
    >
      <StatsEmailCard
        title="很少阅读的发件人"
        description="根据您收件箱最近 3 个月的情况。"
        footnote={
          hiddenCount > 0 ? `另有 ${hiddenCount} 个发件人。` : undefined
        }
        cta={{
          href: selectSuggestedUrl,
          label: "一键退订",
          primary: true,
        }}
      >
        <Section className="px-6 pt-2">
          {senders.map((sender, index) => (
            <SenderRow
              key={sender.email}
              sender={sender}
              href={bulkUnsubscribePageUrl}
              isLast={index === senders.length - 1}
            />
          ))}
        </Section>
      </StatsEmailCard>
    </StatsEmailLayout>
  );
}

InboxHealthEmail.PreviewProps = {
  baseUrl: "https://www.getinboxzero.com",
  emailAccountId: "email-account-id",
  unsubscribeToken: "123",
  suggestionCount: 7,
  yearlyEmailsAvoided: 1248,
  senders: [
    {
      name: "每日优惠",
      email: "deals@shopping.example.com",
      count: 92,
      readPercentage: 2,
    },
    {
      name: "科技新闻简报",
      email: "newsletter@technews.example.com",
      count: 64,
      readPercentage: 8,
    },
    {
      name: "促销更新",
      email: "promo@retailer.example.com",
      count: 48,
      readPercentage: 0,
    },
    {
      name: "网络研讨会邀请",
      email: "events@saas.example.com",
      count: 35,
      readPercentage: 11,
    },
    {
      name: "职位提醒",
      email: "alerts@jobs.example.com",
      count: 26,
      readPercentage: 15,
    },
  ],
} satisfies InboxHealthEmailProps;

// 整行都是一个链接，这样邮件客户端就不会自动链接纯地址。
function SenderRow({
  sender,
  href,
  isLast,
}: {
  sender: SuggestedSender;
  href: string;
  isLast: boolean;
}) {
  const showAddress = sender.name && sender.name !== sender.email;
  const borderClass = `border-t border-solid border-[#EFEFEF] ${
    isLast ? "border-b" : ""
  }`;

  return (
    <Row className={borderClass}>
      <Column className="py-3">
        <Link href={href} className="block no-underline">
          <Text className="m-0 text-[14px] font-semibold leading-5 text-[#242424]">
            {sender.name || sender.email}
          </Text>
          {showAddress && (
            <Text className="m-0 pt-0.5 text-[13px] leading-5 text-[#848484]">
              {sender.email}
            </Text>
          )}
        </Link>
      </Column>
      <Column
        align="right"
        className="w-[110px] whitespace-nowrap py-3 align-top"
      >
        <Text className="m-0 text-[14px] font-medium leading-5 text-[#242424]">
          {sender.count.toLocaleString("en-US")} emails
        </Text>
        <Text className="m-0 pt-0.5 text-[13px] leading-5 text-[#848484]">
          {sender.readPercentage}% read
        </Text>
      </Column>
    </Row>
  );
}

export function getSenderCountText(count: number) {
  return `${count} ${count === 1 ? "sender" : "senders"}`;
}
