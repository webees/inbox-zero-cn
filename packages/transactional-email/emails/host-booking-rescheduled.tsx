import { Section, Text } from "@react-email/components";
import { BookingEmailLayout } from "./components/booking-email-layout";
import {
  HostBookingDetails,
  type HostBookingDetailsProps,
} from "./components/booking-details";

export type HostBookingRescheduledEmailProps = HostBookingDetailsProps & {
  previousFormattedTime: string;
};

export default function HostBookingRescheduledEmail(
  props: HostBookingRescheduledEmailProps,
) {
  const { guestName, formattedTime, previousFormattedTime } = props;
  return (
    <BookingEmailLayout
      headline={`${guestName} 重新安排了预订`}
      subline={formattedTime}
    >
      <Section className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
        <Text className="m-0 text-[13px] text-amber-800">
          原时间：<strong>{previousFormattedTime}</strong>
        </Text>
      </Section>

      <HostBookingDetails {...props} />
      <Text className="m-0 text-[13px] text-gray-600">你的日历已更新。</Text>
    </BookingEmailLayout>
  );
}

HostBookingRescheduledEmail.PreviewProps = {
  eventTitle: "15 min intro",
  formattedTime: "Fri, Nov 13, 2026 · 10:00 AM",
  previousFormattedTime: "Thu, Nov 12, 2026 · 10:00 AM",
  guestEmail: "sarah@acme.co",
  guestName: "Sarah Chen",
  location: "Google Meet",
  dateMonth: "NOV",
  dateDay: "13",
  dateWeekday: "Fri",
  timeRange: "10:00 AM – 10:15 AM",
  timezoneLabel: "Asia/Jerusalem",
} satisfies HostBookingRescheduledEmailProps;
