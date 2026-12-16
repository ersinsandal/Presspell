import { Newsroom } from '../newsroom';
import { Console } from '../console';

export default async function Section({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  return ['dashboard', 'articles'].includes(section) ? <Newsroom /> : <Console section={section} />;
}
