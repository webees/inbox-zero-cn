import { Text } from "@react-email/components";
import { BookingEmailLayout } from "./components/booking-email-layout";
import {
  BookingNote,
  HostBookingDetails,
  type HostBookingDetailsProps,
} from "./components/booking-details";

export type HostBookingConfirmationEmailProps = HostBookingDetailsProps & {
  guestNote?: string | null;
};

export default function HostBookingConfirmationEmail(
  props: HostBookingConfirmationEmailProps,
) {
  const { guestName, formattedTime } = props;
  return (
    <BookingEmailLayout
      headline={`来自 ${guestName} 的新预订`}
      subline={formattedTime}
    >
      <HostBookingDetails {...props}>
        {props.guestNote ? (
          <BookingNote label="访客备注" note={props.guestNote} />
        ) : null}
      </HostBookingDetails>
      <Text className="m-0 text-[13px] text-gray-600">
        日历服务商会向参与者发送邀请。
      </Text>
    </BookingEmailLayout>
  );
}

HostBookingConfirmationEmail.PreviewProps = {
  eventTitle: "15 min intro",
  formattedTime: "Thu, Nov 12, 2026 · 10:00 AM",
  guestEmail: "sarah@acme.co",
  guestName: "Sarah Chen",
  location: "Google Meet",
  dateMonth: "NOV",
  dateDay: "12",
  dateWeekday: "Thu",
  timeRange: "10:00 AM – 10:15 AM",
  timezoneLabel: "Asia/Jerusalem",
  guestNote:
    "Hey Elie, building a B2B email tool, would love to chat about your AI rules approach.",
} satisfies HostBookingConfirmationEmailProps;
