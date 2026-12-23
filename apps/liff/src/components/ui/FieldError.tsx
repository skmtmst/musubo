import type { ReactNode } from 'react';

export default function FieldError({ children,tone='error' }: { children: ReactNode;tone?:'error'|'notice' }) {
  if(tone==='notice')return <div role="alert" className="space-y-2 rounded-(--liff-radius) bg-liff-chip px-3.5 py-3">{children}</div>;
  return <p role="alert" className="text-[13px] leading-5 text-danger">{children}</p>;
}
