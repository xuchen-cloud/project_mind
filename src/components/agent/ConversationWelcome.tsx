import noriBust from "../../assets/home/nori-bust.png";

export function ConversationWelcome() {
  return <div className="conversation-welcome">
    <div className="conversation-welcome__content">
      <img src={noriBust} width={96} height={96} alt="" draggable={false} />
      <h2>今天想聊点什么？</h2>
    </div>
  </div>;
}
