/** 実行環境が持つ通信の口。試験やほかの経路の読み込みで要らないように、使う時だけ読む。 */
export { connect } from 'cloudflare:sockets';
