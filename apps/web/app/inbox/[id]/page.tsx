'use client';
import { useParams } from 'next/navigation';
import { InboxDetailContent } from './InboxDetailContent';
export default function InboxDetail() {
  const { id } = useParams<{ id: string }>();
  return <InboxDetailContent id={id} />;
}
