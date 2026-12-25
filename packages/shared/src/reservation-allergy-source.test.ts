import {it,expect} from 'vitest';
import {seatBoardEntry} from './reservation-board.js';
it('共通盤は今の友だち情報に品目があれば今の値を使い、空や読めない時だけ予約時の控えで注意とコース重なりを守る',()=>{
 const row={id:'r',store_id:'s',starts_at:'2027-10-01T09:00:00Z',ends_at:'2027-10-01T11:00:00Z',guest_count:2,status:'confirmed',allergies_json:'[]',allergy_note:null,friend_allergy:'["えび"]',friend_allergy_status:'ready',dining_snapshot_json:JSON.stringify({allergy:'["かに"]',courseAllergens:['えび','かに']})};
 // 今の友だち情報に品目があれば今の値（えび）だけを使い、控え（かに）は混ぜない
 expect(seatBoardEntry(row)).toMatchObject({allergyState:'present',allergyNoticeKind:'danger',allergenOverlap:['えび']});
 // 予約が未回答で今の友だち情報が空の時は、控え（かに）で注意と重なりを残す
 expect(seatBoardEntry({...row,friend_allergy:null})).toMatchObject({allergyState:'present',allergyNoticeKind:'danger',allergenOverlap:['かに']});
 // 予約が未回答で今の友だち情報を読めない時も、控え（かに）があれば danger にする
 expect(seatBoardEntry({...row,friend_allergy:null,friend_allergy_status:'unreadable'})).toMatchObject({allergyState:'present',allergyNoticeKind:'danger',allergenOverlap:['かに']});
 // 控えも空や「なし」なら未回答または読取不能のまま
 expect(seatBoardEntry({...row,friend_allergy:null,dining_snapshot_json:JSON.stringify({allergy:'["なし"]',courseAllergens:['えび']})})).toMatchObject({allergyState:'unset',allergyNoticeKind:'unset',allergenOverlap:[]});
 expect(seatBoardEntry({...row,friend_allergy:null,friend_allergy_status:'unreadable',dining_snapshot_json:JSON.stringify({allergy:'["なし"]',courseAllergens:['えび']})})).toMatchObject({allergyState:'unset',allergyNoticeKind:'unreadable',allergenOverlap:[]});
 // 予約が「なし」の時は控えを使わず、今の友だち情報に品目があれば琥珀注意になる
 expect(seatBoardEntry({...row,allergies_json:JSON.stringify([{kind:'option',value:'なし'}])})).toMatchObject({allergyState:'none',allergyNoticeKind:'friend_caution',allergenOverlap:['えび']});
 expect(seatBoardEntry({...row,friend_allergy:null,allergies_json:JSON.stringify([{kind:'option',value:'なし'}])})).toMatchObject({allergyState:'none',allergyNoticeKind:'none',allergenOverlap:[]});
});
