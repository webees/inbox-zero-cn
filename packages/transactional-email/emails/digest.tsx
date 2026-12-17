import {
  Body,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Img,
  Link,
  Section,
  Tailwind,
  Text,
} from "@react-email/components";

type DigestItem = {
  from: string;
  subject: string;
  content: string;
};

const colorClasses = {
  blue: {
    bg: "bg-blue-50",
    text: "text-blue-800",
    leftBorder: "border-l-blue-400",
    bgAccent: "bg-blue-100",
  },
  green: {
    bg: "bg-green-50",
    text: "text-green-800",
    leftBorder: "border-l-green-400",
    bgAccent: "bg-green-100",
  },
  purple: {
    bg: "bg-purple-50",
    text: "text-purple-800",
    leftBorder: "border-l-purple-400",
    bgAccent: "bg-purple-100",
  },
  amber: {
    bg: "bg-amber-50",
    text: "text-amber-800",
    leftBorder: "border-l-amber-400",
    bgAccent: "bg-amber-100",
  },
  gray: {
    bg: "bg-gray-50",
    text: "text-gray-800",
    leftBorder: "border-l-gray-400",
    bgAccent: "bg-gray-100",
  },
  pink: {
    bg: "bg-pink-50",
    text: "text-pink-800",
    leftBorder: "border-l-pink-400",
    bgAccent: "bg-pink-100",
  },
  red: {
    bg: "bg-red-50",
    text: "text-red-800",
    leftBorder: "border-l-red-400",
    bgAccent: "bg-red-100",
  },
} as const;

type NormalizedCategoryData = {
  count: number;
  senders: string[];
  items: DigestItem[];
};

export type DigestEmailProps = {
  baseUrl: string;
  unsubscribeToken: string;
  date?: Date;
  ruleNames?: Record<string, string>;
  emailAccountId: string;
  [key: string]:
    | NormalizedCategoryData
    | DigestItem[]
    | undefined
    | string
    | Date
    | Record<string, string>
    | undefined;
};
export default function DigestEmail(props: DigestEmailProps) {
  const {
    baseUrl = "https://www.getinboxzero.com",
    unsubscribeToken,
    ruleNames,
    emailAccountId,
    ...digestData
  } = props;

  const categoryColors: Record<string, keyof typeof colorClasses> = {
    newsletter: "blue",
    receipt: "green",
    marketing: "purple",
    calendar: "amber",
    coldEmail: "gray",
    notification: "pink",
    toReply: "red",
  };

  // Check if there are any items to display
  const hasItems = Object.keys(digestData).some((key) => {
    const categoryData = normalizeCategoryData(key, digestData[key]);
    return categoryData && categoryData.count > 0;
  });

  const renderEmailContent = (item: DigestItem) => {
    if (!item.content) return null;

    const contentText = item.content;

    // Split content by newlines and render each line separately
    const lines = contentText.split("\n").filter((line: string) => line.trim());

    // If there are multiple lines, render as bullet points
    if (lines.length > 1) {
      return (
        <div>
          <ul className="m-0 pl-[20px]">
            {lines.map((line: string, index: number) => {
              // Remove leading bullet point characters (•, -, *, etc.) if present
              const cleanedLine = line.trim().replace(/^[•\-*]\s+/, "");
              return (
                <li key={index} className="text-[14px] text-gray-800 mb-[1px]">
                  {cleanedLine}
                </li>
              );
            })}
          </ul>
        </div>
      );
    } else {
      // 单行内容
      return (
        <Text className="text-[14px] text-gray-800 mt-[4px] mb-0 leading-[1.5]">
          {contentText}
        </Text>
      );
    }
  };

  const CategorySection = ({
    categoryKey,
    categoryData,
  }: {
    categoryKey: string;
    categoryData: NormalizedCategoryData;
  }) => {
    const colors = colorClasses[categoryColors[categoryKey] || "gray"];

    if (categoryData.items.length > 0) {
      return (
        <Section className="mb-[8px]" id={categoryKey}>
          <div className="mb-[8px]">
            <div className="text-left mb-[8px]">
              <div className="px-4 py-3">
                <Text className="text-[16px] text-gray-700 mt-0 mb-0">
                  {categoryData.count}{" "}
                  <span className={`${colors.text} font-semibold`}>
                    {ruleNames?.[categoryKey] || categoryKey}
                  </span>
                  {" 来自 "}
                  {categoryData.senders.map((sender, index) => {
                    if (index === 0) {
                      return sender;
                    } else {
                      return `, ${sender}`;
                    }
                  })}
                  {categoryData.count > 5 && " 以及更多"}
                </Text>
              </div>
            </div>

            <div
              className={`border-l-[4px] border-t border-r border-b border-solid border-gray-200 ${colors.leftBorder} bg-[#fdfefe] rounded-[8px] overflow-hidden`}
            >
              {categoryData.items.map((item, index) => (
                <div key={index}>
                  <div className="p-[20px]">
                    {/* 邮件头部 */}
                    <div className="mb-[12px]">
                      <Text className="text-[16px] font-bold text-gray-900 mt-0 mb-0">
                        {item.subject}
                      </Text>
                      <Text className="text-[14px] text-gray-700 mt-[2px] mb-0">
                        发件人：{" "}
                        <span className="font-medium text-gray-800">
                          {item.from}
                        </span>
                      </Text>
                    </div>

                    {/* 邮件内容 */}
                    {renderEmailContent(item)}
                  </div>

                  {/* 分隔线——最后一项之后不显示 */}
                  {index < categoryData.items.length - 1 && (
                    <Hr className="border-solid border-gray-200 my-0 mx-[20px]" />
                  )}
                </div>
              ))}
            </div>
          </div>
        </Section>
      );
    } else {
      // 没有重点内容的分类，显示得更紧凑
      return (
        <div className="mb-[4px]" id={categoryKey}>
          <div className="px-4 py-2">
            <Text className="text-[16px] text-gray-700 mt-0 mb-0">
              {categoryData.count}{" "}
              <span className={`${colors.text} font-semibold`}>
                {ruleNames?.[categoryKey] || categoryKey}
              </span>
              {" 来自 "}
              {categoryData.senders.map((sender, index) => {
                if (index === 0) {
                  return sender;
                } else {
                  return `, ${sender}`;
                }
              })}
              {categoryData.count > 5 && " 以及更多"}
            </Text>
          </div>
        </div>
      );
    }
  };

  return (
    <Html>
      <Head />
      <Tailwind>
        <Body className="bg-white font-sans">
          <Container className="mx-auto w-full max-w-[600px] p-0">
            <Section className="p-4 text-center">
              <Link href={baseUrl} className="text-[15px]">
                <Img
                  src={"https://www.getinboxzero.com/icon.png"}
                  width="40"
                  height="40"
                  alt="Inbox Zero"
                  className="mx-auto my-0"
                />
              </Link>

              <Text className="mx-0 mb-8 mt-4 p-0 text-center text-2xl font-normal">
                <span className="font-semibold tracking-tighter">
                  Inbox Zero
                </span>
              </Text>

              <Heading className="my-4 text-4xl font-medium leading-tight">
                你的邮件摘要
              </Heading>
              <Text className="mb-8 text-lg leading-8">
                以下是你的收件箱动态摘要。
              </Text>
            </Section>

            {hasItems ? (
              Object.keys(digestData).map((categoryKey) => {
                const categoryData = normalizeCategoryData(
                  categoryKey,
                  digestData[categoryKey],
                );
                if (!categoryData) return null;

                return (
                  <CategorySection
                    key={categoryKey}
                    categoryKey={categoryKey}
                    categoryData={categoryData}
                  />
                );
              })
            ) : (
              <Section className="mb-8 text-center">
                <Text className="text-gray-500 text-lg">
                  本邮件摘要中没有可汇总的邮件。
                </Text>
                <Text className="text-gray-400 text-sm mt-2">
                  有需要汇报的邮件时，我们会向你发送摘要。
                </Text>
              </Section>
            )}
            <Hr className="border-solid border-gray-200 my-[24px]" />
            <Footer
              baseUrl={baseUrl}
              unsubscribeToken={unsubscribeToken}
              emailAccountId={emailAccountId}
            />
          </Container>
        </Body>
      </Tailwind>
    </Html>
  );
}

DigestEmail.PreviewProps = {
  baseUrl: "https://www.getinboxzero.com",
  unsubscribeToken: "123",
  emailAccountId: "123",
  ruleNames: {
    newsletter: "新闻简报",
    receipt: "收据",
    marketing: "营销",
    calendar: "日历",
    coldEmail: "冷邮件",
    notification: "通知",
    toReply: "待回复",
    travel: "旅行",
    funnyStuff: "趣闻",
    orders: "订单",
  },
  newsletter: [
    {
      from: "Morning Brew",
      subject: "🔥 今日热门商业新闻",
      content: "Apple 发布 Vision Pro 2，设计轻了 40%，售价 $2,499",
    },
    {
      from: "The New York Times",
      subject: "突发新闻：最新进展",
      content: "随着通胀显现出降温至 3.2% 的迹象，美联储暗示可能降息",
    },
    {
      from: "Product Hunt Daily",
      subject: "🚀 今日最热门科技产品",
      content:
        "Claude Projects：Anthropic 为整理 AI 对话而推出的新工作区（847 个赞）",
    },
    {
      from: "TechCrunch",
      subject: "初创公司融资汇总：2024 年第一季度",
      content: "AI 初创公司第一季度融资 $12B，同比增长 45%",
    },
    {
      from: "The Verge",
      subject: "CES 2024：最佳设备与发布公告",
      content: "Samsung 发布透明 MicroLED 显示屏",
    },
    {
      from: "Ars Technica",
      subject: "SpaceX Starship 实现轨道里程碑",
      content: "Starship 原型机成功发射并着陆",
    },
    {
      from: "Wired",
      subject: "量子计算的未来",
      content: "IBM 达到 1,000+ 量子比特里程碑",
    },
    {
      from: "MIT Technology Review",
      subject: "值得关注的气候技术创新",
      content: "直接空气捕集技术取得突破",
    },
  ],
  receipt: [
    {
      from: "Amazon",
      subject: "Order #123-4567890-1234567",
      content: "Your order has been delivered to your doorstep.",
    },
    {
      from: "Uber Eats",
      subject: "Your food is on the way!",
      content: "Estimated delivery: 15-20 minutes",
    },
    {
      from: "Netflix",
      subject: "Payment received for Netflix subscription",
      content: "Amount: $15.99\nNext billing date: March 15, 2024",
    },
    {
      from: "Spotify",
      subject: "Premium subscription renewed",
      content:
        "Your Spotify Premium subscription has been renewed for $9.99/month.",
    },
    {
      from: "Apple",
      subject: "iCloud storage payment",
      content: "iCloud+ 50GB plan renewed for $0.99/month.",
    },
    {
      from: "Starbucks",
      subject: "Receipt for your purchase",
      content: "Location: Downtown Store, Total: $18.75",
    },
    {
      from: "Target",
      subject: "Order confirmation #TGT-789456",
      content:
        "Order total: $67.89\nItems: 5 items\nEstimated delivery: Tomorrow\nTracking: UPS 1Z999AA1234567890",
    },
    {
      from: "DoorDash",
      subject: "Your delivery is complete",
      content:
        "Restaurant: Thai Palace\nOrder: Pad Thai, Spring Rolls, Thai Iced Tea\nTotal: $32.45\nTip: $5.00",
    },
    {
      from: "Walmart",
      subject: "Online order shipped",
      content:
        "订单 #WM-456789\n商品：3 件\n总计：$89.99\n承运商：FedEx\n运单号：123456789012",
    },
    {
      from: "Costco",
      subject: "月度会员续订",
      content:
        "高级会员已续订\n年费：$120.00\n下次续订：2025 年 3 月 15 日\n权益：2% 返现、旅行折扣",
    },
  ],
  marketing: [
    {
      from: "Spotify",
      subject: "限时优惠：$0.99 享 3 个月高级版",
      content: "通过此专属优惠升级你的音乐体验",
    },
    {
      from: "Nike",
      subject: "新品上架：夏季新品系列 🔥",
      content: "抢先选购我们的最新款式，售完即止",
    },
    {
      from: "Airbnb",
      subject: "你附近的周末度假灵感",
      content: "探索距离你所在地 2 小时车程内的独特住宿",
    },
  ],
  calendar: [
    {
      from: "Sarah Johnson",
      subject: "团队每周同步会",
      content:
        "标题：团队每周同步会\n日期：明天 10:00 - 11:00 • 3 号会议室 / Zoom",
    },
    {
      from: "Michael Chen",
      subject: "季度回顾",
      content:
        "标题：季度回顾\n日期：5 月 26 日星期五 14:00 - 16:00 • A 会议室",
    },
    {
      from: "个人日历",
      subject: "牙医预约",
      content: "标题：牙医预约\n日期：5 月 29 日星期一 9:30 • 市中心牙科诊所",
    },
  ],
  coldEmail: [
    {
      from: "David Williams",
      subject: "面向你企业的合作机会",
      content: "增长解决方案公司",
    },
    {
      from: "Jennifer Lee",
      subject: "想在本周安排一次简短通话",
      content: "风险投资合伙公司",
    },
    {
      from: "Robert Taylor",
      subject: "隆重推出我们的新 B2B 解决方案",
      content: "企业技术解决方案公司",
    },
  ],
  notification: [
    {
      from: "LinkedIn",
      subject: "来自 Sarah M. 的新连接请求",
      content: "Sarah M. 想在 LinkedIn 上与你建立连接。",
    },
    {
      from: "Slack",
      subject: "#general 中有新消息",
      content: "Alex：有人能帮我处理部署问题吗？",
    },
    {
      from: "GitHub",
      subject: "拉取请求 #1234 需要你审阅",
      content: "仓库：myapp\n分支：feature/new-feature\n更改的文件：15",
    },
    {
      from: "Twitter",
      subject: "新粉丝：@techguru",
      content: "你在 Twitter 上有了一位新粉丝。",
    },
    {
      from: "Discord",
      subject: "#development 中有新消息",
      content: "Mike：新的 API endpoint 运行得非常好！",
    },
  ],
  toReply: [
    {
      from: "John Smith",
      subject: "回复：项目提案反馈",
      content: "收到：昨天 16:30 • 截止：今天",
    },
    {
      from: "客户 XYZ",
      subject: "关于最新交付成果的问题",
      content: "收到：周一 10:15 • 截止：明天",
    },
    {
      from: "人力资源部",
      subject: "年度评估日程安排",
      content: "收到：周二 9:00 • 截止：周五",
    },
  ],
  // --- 用于测试的自定义分类 ---
  travel: [
    {
      from: "Expedia",
      subject: "你飞往巴黎的航班已预订！",
      content: "航班于 7 月 10 日 19:00 起飞。确认码 #ABC123。",
    },
    {
      from: "Airbnb",
      subject: "即将入住蒙马特",
      content: "入住：7 月 11 日，退房：7 月 18 日。房东：Marie。",
    },
  ],
  funnyStuff: [
    {
      from: "The Onion",
      subject: "当地男子不确定自己生活在模拟世界还是密尔沃基",
      content: "当地男子看到三个人戴着奶酪帽子后开始质疑现实。",
    },
    {
      from: "Reddit",
      subject: "今日热门梗图",
      content: "一只戴着太阳镜、骑着 Roomba 的猫。",
    },
  ],
  orders: [
    {
      from: "Shopify",
      subject: "订单 #SHOP-2024-001",
      content:
        "订单 ID：SHOP-2024-001\n总计：$89.99\n状态：已发货\n运单号：1Z999AA1234567890",
    },
    {
      from: "Etsy",
      subject: "你的手工首饰订单",
      content:
        "卖家：HandmadeCrafts\n商品：纯银项链\n价格：$45.00\n预计送达：3 月 15 日至 20 日",
    },
    {
      from: "Amazon",
      subject: "订单 #114-1234567-8901234",
      content:
        "订单号：114-1234567-8901234\n商品：3 件\n总计：$156.78\n送达时间：明天 20:00 前",
    },
  ],
};

function Footer({
  baseUrl,
  unsubscribeToken,
  emailAccountId,
}: {
  baseUrl: string;
  unsubscribeToken: string;
  emailAccountId: string;
}) {
  return (
    <Section className="mt-8 text-center text-sm text-gray-500">
      <Text className="m-0">
        你收到这封邮件，是因为你在 Inbox Zero 设置中启用了邮件摘要。
      </Text>
      <div className="mt-[8px]">
        <Link
          href={`${baseUrl}/api/unsubscribe?token=${unsubscribeToken}`}
          className="text-gray-500 underline mr-[16px]"
        >
          退订
        </Link>
        <Link
          href={`${baseUrl}/${emailAccountId}/automation?tab=settings`}
          className="text-gray-500 underline"
        >
          自定义接收内容
        </Link>
      </div>
    </Section>
  );
}

export const generateDigestSubject = (props: DigestEmailProps): string => {
  const { ruleNames, ...digestData } = props;

  const categoriesWithCounts: Array<{ name: string; count: number }> = [];

  Object.keys(digestData).forEach((key) => {
    const categoryData = normalizeCategoryData(key, digestData[key]);
    if (categoryData && categoryData.count > 0) {
      const displayName = ruleNames?.[key] || key;
      categoriesWithCounts.push({
        name: displayName,
        count: categoryData.count,
      });
    }
  });

  const topCategories = categoriesWithCounts
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);

  if (topCategories.length === 0) {
    return "Your email digest";
  }

  if (topCategories.length === 1) {
    const { name, count } = topCategories[0];
    return `Summary of ${count} ${name} email${count === 1 ? "" : "s"}`;
  }

  if (topCategories.length === 2) {
    const [first, second] = topCategories;
    return `Summary of ${first.count} ${first.name} and ${second.count} ${second.name} emails`;
  }

  const [first, second, third] = topCategories;
  return `Summary of ${first.count} ${first.name}, ${second.count} ${second.name} and ${third.count} ${third.name} emails`;
};

const normalizeCategoryData = (
  _key: string,
  data:
    | DigestItem[]
    | NormalizedCategoryData
    | string
    | Date
    | Record<string, string>
    | undefined,
): NormalizedCategoryData | null => {
  if (Array.isArray(data)) {
    const items = data;
    const senders = Array.from(new Set(items.map((item) => item.from))).slice(
      0,
      5,
    );
    return {
      count: items.length,
      senders,
      items,
    };
  } else if (
    data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    "count" in data &&
    "senders" in data &&
    "items" in data &&
    typeof data.count === "number" &&
    Array.isArray(data.senders) &&
    Array.isArray(data.items)
  ) {
    return data as NormalizedCategoryData;
  }
  return null;
};
