import {it,expect} from 'vitest';
import {seatBoardEntry} from './reservation-board.js';
it('共通盤でも空の入力より友だち由来の写しを使い、明示なしは優先する',()=>{
 const row={id:'r',store_id:'s',starts_at:'2027-10-01T09:00:00Z',ends_at:'2027-10-01T11:00:00Z',guest_count:2,status:'confirmed',allergies_json:'[]',allergy_note:null,dining_snapshot_json:JSON.stringify({allergy:'["えび"]',courseAllergens:['えび']})};
 expect(seatBoardEntry(row)).toMatchObject({allergyState:'present',allergenOverlap:['えび']});
 expect(seatBoardEntry({...row,allergies_json:JSON.stringify([{kind:'option',value:'なし'}])})).toMatchObject({allergyState:'none',allergenOverlap:[]});
});
