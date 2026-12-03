import { redirect } from "next/navigation";

/** 根路由直接导向后台运营概览，未登录态由 Edge Middleware 统一拦截至 /login */
export default function AdminRootPage() {
  redirect("/overview");
}
