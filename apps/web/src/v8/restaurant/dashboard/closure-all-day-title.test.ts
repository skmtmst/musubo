import {expect,it} from 'vitest'
import {closeGroupTitle,groupCloseTasks} from './summarize'
it.each([
 ['2030-05-09T15:00:00Z','2030-05-10T15:00:00Z','5/10（金）終日'],
 ['2030-05-09T15:00:00Z','2030-05-12T15:00:00Z','5/10（金）〜5/12（日）終日'],
])('終日の休みを翌日の0時まで休むと読み違えない %s',(startsAt,endsAt,expected)=>{
 const groups=groupCloseTasks([{id:'closure',storeId:'s',slotId:null,closureId:'c',closureKind:'temporary',kind:'window',channel:'hotpepper',status:'close',reason:'closure',allDay:true,startsAt,endsAt,remainingSeats:null,recipientIds:[],createdAt:'',updatedAt:''}],[])
 expect(closeGroupTitle(groups[0])).toBe(expected)
})
it.each([['invalid','2030-05-12T15:00:00Z'],['2030-05-09T15:00:00Z','invalid']])('終日の不正な日付でも一覧全体を落とさない %s',(startsAt,endsAt)=>{expect(()=>closeGroupTitle({startsAt,endsAt,allDay:true})).not.toThrow()})
