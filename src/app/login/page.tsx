import { getDemoPublicConfig } from '@/lib/demo-mode';
import LoginForm from './LoginForm';

export const dynamic = 'force-dynamic';

export default function LoginPage() {
    const demoConfig = getDemoPublicConfig();
    return <LoginForm demoConfig={demoConfig} />;
}
