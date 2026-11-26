import { ApiDocs } from '@/components/api-docs';
import { pageMetadata } from '@/lib/seo';

export const metadata = pageMetadata({
  title: 'API documentation',
  description:
    'Calling Agex API v1: start AI calling campaigns, read call results and receive signed webhooks from your own systems.',
  path: '/docs',
});

const BASE = `${process.env.NEXT_PUBLIC_SITE_URL || 'https://callingagex.armedias.com'}/api/v1`;

export default function DocsPage() {
  return <ApiDocs brand="Calling Agex" base={BASE} platform />;
}
