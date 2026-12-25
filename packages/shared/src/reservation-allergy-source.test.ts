import {it,expect} from 'vitest';
import {seatBoardEntry} from './reservation-board.js';
it('共通盤は仮押さえ時の写しではなく予約の答えと今の友だち情報を合わせ、予約のなしも琥珀注意とコース重なりを保つ',()=>{
 const row={id:'r',store_id:'s',starts_at:'2027-10-01T09:00:00Z',ends_at:'2027-10-01T11:00:00Z',guest_count:2,status:'confirmed',allergies_json:'[]',allergy_note:null,friend_allergy:'["えび"]',friend_allergy_status:'ready',dining_snapshot_json:JSON.stringify({allergy:'["かに"]',courseAllergens:['えび']})};
 expect(seatBoardEntry(row)).toMatchObject({allergyState:'present',allergyNoticeKind:'danger',allergenOverlap:['えび']});
 expect(seatBoardEntry({...row,friend_allergy:null})).toMatchObject({allergyState:'unset',allergyNoticeKind:'unset',allergenOverlap:[]});
 expect(seatBoardEntry({...row,allergies_json:JSON.stringify([{kind:'option',value:'なし'}])})).toMatchObject({allergyState:'none',allergyNoticeKind:'friend_caution',allergenOverlap:['えび']});
 expect(seatBoardEntry({...row,friend_allergy:null,friend_allergy_status:'unreadable'})).toMatchObject({allergyState:'unset',allergyNoticeKind:'unreadable',allergenOverlap:[]});
});
