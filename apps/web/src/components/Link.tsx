import NextLink from 'next/link';
import type { ComponentProps } from 'react';

/**
 * A link that asks the server only when it is followed (ADR-0073). By itself Next.js asks in advance
 * for every link on the screen: about 55 requests for each page we open, which bring nothing here,
 * because every page is made for the person and the period at that moment.
 */
export default function Link(props: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={false} {...props} />;
}
