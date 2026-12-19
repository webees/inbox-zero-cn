import {
  GraphPagination,
  resolveMicrosoftGraphNextLink,
} from "@/utils/outlook/page-token";
import { escapeSearchValue } from "@/utils/outlook/search-escape";
import type { Contact, Person } from "@microsoft/microsoft-graph-types";
import type { Logger } from "@/utils/logger";
import { withMicrosoftGraphRetry } from "@/utils/outlook/retry";
import type { OutlookClient } from "@/utils/outlook/client";
import { isOutlookAccessDeniedError } from "@/utils/error";
import {
  ContactsAccessDeniedError,
  type EmailContact,
  MAX_CONTACT_RESULTS,
  normalizeContactCandidates,
} from "@/utils/email/contact";

const CONTACTS_PAGE_SIZE = 50;
// Graph contacts don't support substring filtering server-side, so we page
// through saved contacts client-side; the cap bounds round-trips for queries
// with few or no matches.
const MAX_CONTACT_PAGES = 20;

type OutlookContactsPage = {
  value?: Contact[];
  "@odata.nextLink"?: string;
};

export async function searchContacts(
  client: OutlookClient,
  query: string,
  logger: Logger,
) {
  const trimmedQuery = query.trim();

  // Neither source alone covers a mailbox: /me/contacts reads only the default
  // 已保存联系人文件夹，而 /me/people 会补充目录和最近联系人。
  // 这些作用域是可选的，且是在不同时间请求的，
  // 因此一个账号可能只有其中一项——某个来源被拒绝时，
  // 不得因此屏蔽另一个来源。
  const [saved, people] = await Promise.all([
    loadContactSource(
      () => listSavedContacts(client, trimmedQuery, logger),
      "contacts",
      logger,
    ),
    loadContactSource(
      () => searchRelevantPeople(client, trimmedQuery, logger),
      "people",
      logger,
    ),
  ]);

  if (saved.deniedError && people.deniedError) {
    throw new ContactsAccessDeniedError({ cause: saved.deniedError });
  }

  // 已保存的联系人优先，因为它们是由用户整理的地址簿；
  // 随后由按相关性排序的人员填充剩余位置。
  return normalizeContactCandidates([
    ...(saved.contacts ?? []),
    ...(people.contacts ?? []),
  ]);
}

async function loadContactSource(
  load: () => Promise<EmailContact[]>,
  source: "contacts" | "people",
  logger: Logger,
) {
  try {
    return { contacts: await load(), deniedError: undefined };
  } catch (error) {
    if (!isContactSourceDenied(error)) throw error;

    logger.info("未获允许访问 Outlook 联系人来源", { source });
    return { contacts: undefined, deniedError: error };
  }
}

// Graph 在缺少委托作用域时会返回 403，其错误代码因资源而异
//（Outlook 为 ErrorAccessDenied，People 为 Authorization_RequestDenied），
// 因此当代码无法识别时回退到状态码判断。
function isContactSourceDenied(error: unknown) {
  return (
    isOutlookAccessDeniedError(error) ||
    (error as { statusCode?: number })?.statusCode === 403
  );
}

async function listSavedContacts(
  client: OutlookClient,
  query: string,
  logger: Logger,
) {
  const graphClient = client.getClient();
  const normalizedQuery = query.toLowerCase();
  const candidates: EmailContact[] = [];
  let contacts: EmailContact[] = [];
  let request = graphClient
    .api("/me/contacts")
    .select("displayName,emailAddresses")
    .top(CONTACTS_PAGE_SIZE);

  const pagination = new GraphPagination();
  for (let pageIndex = 0; pageIndex < MAX_CONTACT_PAGES; pageIndex++) {
    const page: OutlookContactsPage = await withMicrosoftGraphRetry(
      () => request.get(),
      logger,
    );
    for (const contact of page.value ?? []) {
      const emailAddresses =
        contact.emailAddresses?.flatMap((email) =>
          email.address ? [email.address] : [],
        ) ?? [];
      const matchesQuery =
        !normalizedQuery ||
        contact.displayName?.toLowerCase().includes(normalizedQuery) ||
        emailAddresses.some((emailAddress) =>
          emailAddress.toLowerCase().includes(normalizedQuery),
        );

      if (!matchesQuery) continue;

      candidates.push(
        ...emailAddresses.map((emailAddress) => ({
          emailAddress,
          name: contact.displayName ?? undefined,
        })),
      );
    }

    contacts = normalizeContactCandidates(candidates, MAX_CONTACT_RESULTS);
    if (contacts.length === MAX_CONTACT_RESULTS) return contacts;

    const candidate = page["@odata.nextLink"];
    if (!candidate) return contacts;
    const nextLink = resolveMicrosoftGraphNextLink(
      pagination.next(
        candidate.startsWith("/me/contacts?") ? `/v1.0${candidate}` : candidate,
      ),
    );
    if (!nextLink) {
      logger.warn(
        "Stopped Outlook contact search on an invalid or repeated page",
      );
      return contacts;
    }
    request = graphClient.api(nextLink);
  }

  logger.warn("Stopped Outlook contact search after max pages", {
    maxPages: MAX_CONTACT_PAGES,
  });
  return contacts;
}

async function searchRelevantPeople(
  client: OutlookClient,
  query: string,
  logger: Logger,
) {
  let request = client
    .getClient()
    .api("/me/people")
    .select("displayName,scoredEmailAddresses,userPrincipalName");

  if (query) {
    // The Graph SDK does not URL-encode $search, so a raw "#" or "&" would cut the query off.
    request = request.search(
      encodeURIComponent(`"${escapeSearchValue(query)}"`),
    );
  }

  const response: { value?: Person[] } = await withMicrosoftGraphRetry(
    () => request.top(MAX_CONTACT_RESULTS).get(),
    logger,
  );

  return (response.value ?? []).flatMap((person) => {
    const addresses = person.scoredEmailAddresses?.length
      ? person.scoredEmailAddresses.map((email) => email.address)
      : [person.userPrincipalName];

    return addresses.flatMap((emailAddress) =>
      emailAddress
        ? [{ emailAddress, name: person.displayName ?? undefined }]
        : [],
    );
  });
}
