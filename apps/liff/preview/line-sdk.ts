/** 見本ではLINEのログイン・画面操作・外部ウィンドウも実行しない。 */
export default {
 init:async()=>{},isLoggedIn:()=>true,login:()=>{},
 getProfile:async()=>({userId:'sample-user',displayName:'見本のお客さま'}),
 getIDToken:()=> 'sample-not-a-token',getAccessToken:()=>null,
 closeWindow:()=>{},openWindow:()=>{},
};
