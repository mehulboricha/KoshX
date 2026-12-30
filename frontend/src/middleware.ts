import { NextResponse, type NextRequest } from "next/server";

export function middleware(req: NextRequest) {
  const backendUrl = process.env.KOSHX_BACKEND_URL || "http://localhost:8003";
  const target = `${backendUrl.replace(/\/$/, "")}${req.nextUrl.pathname}${req.nextUrl.search}`;
  return NextResponse.rewrite(target);
}

export const config = {
  matcher: "/api/:path*",
};
