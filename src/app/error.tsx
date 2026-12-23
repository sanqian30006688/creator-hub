'use client'
export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="wrap">
      <section className="box form betaCard">
        <h2>暂时无法加载页面</h2>
        <p role="alert">
          请检查本地服务和登录状态。如果刚刚提交了订单，请先查看已有记录，避免重复提交。
        </p>
        <button className="primary" onClick={reset}>
          重新加载
        </button>
        <a className="link" href="/beta">
          回到公测登录页
        </a>
      </section>
    </main>
  )
}
