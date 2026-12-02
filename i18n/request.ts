import { cookies, headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { getRequestTimeZone } from "@/lib/tenant/context";

export default getRequestConfig(async () => {
  // The middleware sets x-locale only on public apex pages, whose path decides
  // the language; everywhere else the cookie does.
  const requestedLocale = (await headers()).get("x-locale") ?? (await cookies()).get("locale")?.value;
  const locale = requestedLocale === "et" ? "et" : "en";
  // The tenant's zone, so `useFormatter`/`getFormatter` never print the
  // server's; absent off a tenant host, where nothing is an instant to show.
  const timeZone = await getRequestTimeZone();

  return {
    locale,
    messages: (await import(`../messages/${locale}.json`)).default,
    ...(timeZone ? { timeZone } : {}),
  };
});
