import { cookies } from "next/headers";
import { auth } from "@/auth";
import DashboardShell from "@/components/DashboardShell";
import UnauthorizedGate from "@/components/UnauthorizedGate";
import { hasSessionCookieName } from "@/lib/auth-session";
import { getDemoPublicConfig } from "@/lib/demo-mode";

export default async function DashboardLayout({
    children,
}: Readonly<{
    children: React.ReactNode;
}>) {
    const session = await auth();
    const demoConfig = getDemoPublicConfig();

    if (!session?.user) {
        const cookieStore = await cookies();
        const hasSessionCookie = hasSessionCookieName(
            cookieStore.getAll().map((cookie) => cookie.name)
        );
        return <UnauthorizedGate reason={hasSessionCookie ? "expired" : "unauthorized"} />;
    }

    return (
        <DashboardShell
            initialAuthenticated
            demoMode={demoConfig.enabled}
            demoWebsiteUrl={demoConfig.websiteUrl}
        >
            {children}
        </DashboardShell>
    );
}
