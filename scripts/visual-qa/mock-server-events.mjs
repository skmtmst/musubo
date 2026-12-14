/** 撮影用サーバーの接続・ポート競合・例外処理。 */
export function installMockServerEvents(server, host, port) {
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
  })
  server.on('error', (error) => {
    /*
     * **ポートが埋まっているときは止まる。**
     *
     * ここで握ると、古いモックが動いたまま新しいほうが「起動した」顔をする。
     * そのままでは変更が反映されず、不具合を見落とす。
     */
    if (error.code === 'EADDRINUSE') {
      console.error(`[visual-qa] ${host}:${port} は使用中。先に動いているモックを止める。`)
      process.exit(1)
    }
    console.error('[visual-qa] サーバーの取りこぼし:', error.message)
  })
  process.on('uncaughtException', (error) => {
    console.error('[visual-qa] 落ちずに続ける:', error.message)
  })

}
