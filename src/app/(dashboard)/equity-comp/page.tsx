import { redirect } from 'next/navigation';

export default function EquityCompRedirectPage() {
    redirect('/instruments?tab=equity-comp');
}
