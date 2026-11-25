import { NextRequest, NextResponse } from "next/server";
import {
  DOMAIN_MIGRATION_PATH,
  LEGACY_HOST,
  SITE_ORIGIN,
} from "./app/lib/site-url";

export function proxy(request: NextRequest) {
  const { hostname, pathname } = request.nextUrl;
  const isMigrationRoute =
    pathname === DOMAIN_MIGRATION_PATH ||
    pathname.startsWith(`${DOMAIN_MIGRATION_PATH}/`);
  // Vercel Cron の要求は旧ドメイン（*.vercel.app）に来ることがあり、リダイレクトを追わない。
  // 301 で返すと cron が黙って何もしないので、/api/cron はリダイレクトしない（認証は route が CRON_SECRET で行う）。
  const isCronRoute = pathname === "/api/cron" || pathname.startsWith("/api/cron/");

  if (hostname !== LEGACY_HOST || isMigrationRoute || isCronRoute) {
    return NextResponse.next();
  }

  const destination = new URL(
    `${request.nextUrl.pathname}${request.nextUrl.search}`,
    SITE_ORIGIN
  );

  return NextResponse.redirect(destination, 301);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
