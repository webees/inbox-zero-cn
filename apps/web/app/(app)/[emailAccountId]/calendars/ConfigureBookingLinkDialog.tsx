"use client";

import { useState, type ChangeEvent } from "react";
import { Trash2 } from "lucide-react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useAction } from "next-safe-action/hooks";
import { Input } from "@/components/Input";
import { Button } from "@/components/ui/button";
import {
  BookingLinkDialog,
  BookingLinkDialogFooter,
} from "./BookingLinkDialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { toastError, toastSuccess } from "@/components/Toast";
import { useBookingLinks } from "@/hooks/useBookingLinks";
import { useAccount } from "@/providers/EmailAccountProvider";
import { getActionErrorMessage } from "@/utils/error";
import {
  deleteBookingLinkAction,
  updateBookingLinkAction,
} from "@/utils/actions/booking";
import { BookingLinkLocationType } from "@/generated/prisma/enums";
import { cn } from "@/utils";
import { isProviderVideoLocationType } from "@/utils/booking/location";
import { BookingLinkFields, useBookingLinkForm } from "./BookingLinkFields";

type BookingLink = NonNullable<
  ReturnType<typeof useBookingLinks>["data"]
>["bookingLinks"][number];
type ConfigureBookingLinkTab = "general" | "advanced";

type BookingLinkDialogProps = {
  link: BookingLink;
  onClose: () => void;
  onSaved: () => void;
};

export function ConfigureBookingLinkDialog({
  link,
  onClose,
  onSaved,
}: BookingLinkDialogProps) {
  const { t } = useLingui();
  const [tab, setTab] = useState<ConfigureBookingLinkTab>("general");

  const publicUrl =
    typeof window !== "undefined"
      ? `${window.location.origin.replace(/^https?:\/\//, "")}/book/${link.slug}`
      : `/book/${link.slug}`;

  return (
    <BookingLinkDialog
      title={t`配置预约链接`}
      description={publicUrl}
      onClose={onClose}
      navigation={
        <div className="border-b px-6">
          <div className="flex gap-2">
            <TabButton
              active={tab === "general"}
              onClick={() => setTab("general")}
            >
              <Trans>常规</Trans>
            </TabButton>
            <TabButton
              active={tab === "advanced"}
              onClick={() => setTab("advanced")}
            >
              <Trans>高级</Trans>
            </TabButton>
          </div>
        </div>
      }
    >
      {tab === "general" && (
        <GeneralTab link={link} onClose={onClose} onSaved={onSaved} />
      )}
      {tab === "advanced" && (
        <AdvancedTab link={link} onClose={onClose} onSaved={onSaved} />
      )}
    </BookingLinkDialog>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "-mb-px border-b-2 px-3 py-3 text-sm font-medium transition-colors",
        active
          ? "border-blue-600 text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function GeneralTab({ link, onClose, onSaved }: BookingLinkDialogProps) {
  const { t } = useLingui();
  const { emailAccountId } = useAccount();
  const { data } = useBookingLinks();

  const [noticeDraft, setMinimumNoticeHours] = useState<string>();
  const minimumNoticeHours =
    noticeDraft ?? formatHours(link.minimumNoticeMinutes / 60);
  const hadVideo = isProviderVideoLocationType(link.locationType);
  const form = useBookingLinkForm(data, {
    title: link.title,
    slug: link.slug,
    durationMinutes: link.durationMinutes,
    destinationCalendarId: link.destinationCalendarId,
    videoEnabled: hadVideo,
    description: link.description ?? "",
  });

  const { executeAsync: updateLink, isExecuting: isSaving } = useAction(
    updateBookingLinkAction.bind(null, emailAccountId),
    {
      onError: (error) => {
        toastError({
          description: getActionErrorMessage(
            error.error,
            t`Failed to update booking link`,
          ),
        });
      },
    },
  );

  const handleSave = async () => {
    const minimumNoticeMinutes = parseMinimumNoticeHours(minimumNoticeHours);
    if (minimumNoticeMinutes === null) {
      toastError({
        description: t`Minimum notice must be 0 hours or more.`,
      });
      return;
    }

    try {
      const { videoEnabled, ...changes } = form.edits;
      const result = await updateLink({
        id: link.id,
        ...changes,
        ...(noticeDraft !== undefined && { minimumNoticeMinutes }),
        ...(videoEnabled !== undefined &&
          videoEnabled !== hadVideo && {
            locationType:
              videoEnabled && form.videoLocationType
                ? form.videoLocationType
                : BookingLinkLocationType.CUSTOM,
          }),
      });
      if (hasActionResultError(result)) return;

      toastSuccess({ description: t`预约链接已更新` });
      onSaved();
    } catch (error) {
      toastError({
        description:
          error instanceof Error ? error.message : t`更新预约链接失败`,
      });
    }
  };

  return (
    <>
      <BookingLinkFields form={form} slugPlaceholder="elie">
        <Item variant="outline">
          <ItemContent>
            <ItemTitle>
              <Trans>最短提前通知时间</Trans>
            </ItemTitle>
            <ItemDescription>
              <Trans>在未来指定的小时数内不接受新预约。</Trans>
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Input
              type="number"
              name="minimumNoticeHours"
              min={0}
              max={365 * 24}
              step={0.25}
              rightText={t`小时`}
              className="w-24 tabular-nums"
              registerProps={{
                value: minimumNoticeHours,
                onChange: (event: ChangeEvent<HTMLInputElement>) =>
                  setMinimumNoticeHours(event.target.value),
              }}
            />
          </ItemActions>
        </Item>
      </BookingLinkFields>
      <DialogFooter onClose={onClose} onSave={handleSave} loading={isSaving} />
    </>
  );
}

function AdvancedTab({ link, onClose, onSaved }: BookingLinkDialogProps) {
  const { t } = useLingui();
  const { emailAccountId } = useAccount();
  const { executeAsync: deleteLink, isExecuting: isDeleting } = useAction(
    deleteBookingLinkAction.bind(null, emailAccountId),
    {
      onError: (error) => {
        toastError({
          description: getActionErrorMessage(
            error.error,
            t`Failed to delete booking link`,
          ),
        });
      },
    },
  );

  const handleDelete = async () => {
    const confirmed = window.confirm(
      t`要永久删除此预约链接吗？此操作无法撤销。`,
    );
    if (!confirmed) return;

    try {
      const result = await deleteLink({ id: link.id });
      if (hasActionResultError(result)) return;

      toastSuccess({ description: t`预约链接已删除` });
      onSaved();
    } catch (error) {
      toastError({
        description:
          error instanceof Error ? error.message : t`删除预约链接失败`,
      });
    }
  };

  return (
    <>
      <div className="space-y-4 overflow-y-auto px-6 py-5">
        <Item variant="outline">
          <ItemContent>
            <ItemTitle>
              <Trans>删除预约链接</Trans>
            </ItemTitle>
            <ItemDescription>
              <Trans>永久移除此预约链接及其预约记录。</Trans>
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button
              variant="destructiveSoft"
              onClick={handleDelete}
              loading={isDeleting}
              Icon={Trash2}
            >
              <Trans>删除</Trans>
            </Button>
          </ItemActions>
        </Item>
      </div>

      <BookingLinkDialogFooter>
        <Button variant="outline" onClick={onClose}>
          <Trans>关闭</Trans>
        </Button>
      </BookingLinkDialogFooter>
    </>
  );
}
function DialogFooter({
  onClose,
  onSave,
  loading,
}: {
  onClose: () => void;
  onSave: () => void;
  loading: boolean;
}) {
  return (
    <BookingLinkDialogFooter>
      <Button variant="outline" onClick={onClose}>
        <Trans>取消</Trans>
      </Button>
      <Button onClick={onSave} loading={loading}>
        <Trans>保存</Trans>
      </Button>
    </BookingLinkDialogFooter>
  );
}

function parseMinimumNoticeHours(value: string) {
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours < 0 || hours > 365 * 24) return null;
  return Math.round(hours * 60);
}

function formatHours(value: number) {
  return Number.isInteger(value) ? String(value) : String(value.toFixed(2));
}

function hasActionResultError(
  result:
    | {
        serverError?: string;
        validationErrors?: unknown;
      }
    | undefined,
) {
  return Boolean(result?.serverError || result?.validationErrors);
}
