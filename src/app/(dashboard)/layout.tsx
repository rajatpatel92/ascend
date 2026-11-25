import { cookies } from "next/headers";
import { auth } from "@/auth";
import DashboardShell from "@/components/DashboardShell";
import UnauthorizedGate from "@/components/UnauthorizedGate";
import { hasSessionCookieName } from "@/lib/auth-session";

export default async function DashboardLayout({
    children,
}: Readonly<{
    children: React.ReactNode;
}>) {
    const session = await auth();

    if (!session?.user) {
        const cookieStore = await cookies();
        const hasSessionCookie = hasSessionCookieName(
            cookieStore.getAll().map((cookie) => cookie.name)
        );
        return <UnauthorizedGate reason={hasSessionCookie ? "expired" : "unauthorized"} />;
    }

    return <DashboardShell initialAuthenticated>{children}</DashboardShell>;
}
