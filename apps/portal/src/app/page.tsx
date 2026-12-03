import { redirect } from "next/navigation";

/** 根路由直接导向仪表盘，未登录态由服务端 Middleware 拦截跳转至 /login */
export default function HomePage() {
  redirect("/dashboard");
}
