'use client';
import { useEffect, useState } from 'react';
import type { ApiBroadcast } from '@/lib/api';
/** The identity and correction belong to one account, including a restored draft. */
export function useBroadcastIdentity(accountId: string | null) {
    const [senderId, setSenderId] = useState('');
    const [senderInfo, setSenderInfo] = useState<{
        name: string;
        iconUrl?: string;
    } | null>(null);
    const [correctionDraft, setCorrectionDraft] = useState<ApiBroadcast | null>(null);
    useEffect(() => { setSenderId(''); setSenderInfo(null); setCorrectionDraft(null); }, [accountId]);
    const restoreIdentity = (draft: ApiBroadcast) => { setSenderId(draft.senderId ?? ''); setCorrectionDraft(draft.correctionOfBroadcastId ? draft : null); };
    return { restoreIdentity, senderId, setSenderId, senderInfo, setSenderInfo, correctionDraft, setCorrectionDraft };
}
