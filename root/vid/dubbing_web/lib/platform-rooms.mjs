// P-DEPROOM v2: контракт ядра ctx.platform.rooms (выдаётся только модулю departments, см. ROOMS_ACCESS в modules-web.mjs).
// Ядро не знает файлов и имён отделов: модуль сам вызывает ensure/sync и подключает защиту от удаления.
import { roomForDepartment } from './department-rooms.mjs';

export function createPlatformRooms({ groupRooms }) {
  let guard = () => false;
  return {
    // Для createGroupRooms({ departmentActive }): пока модуль подключил guard и отдел жив, комнату отдела удалить нельзя.
    departmentActive: id => { try { return !!guard(id); } catch { return false; } },
    // Только чтение для остальных модулей (ROOMS_READ_ACCESS): ни записи, ни сообщений, ни участников.
    readApi: {
      async departmentOf(room_id) {
        if (typeof room_id !== 'string' || !room_id) return null;
        try { const room = await groupRooms.get(room_id); return room?.department || null; } catch { return null; }
      },
    },
    api: {
      ensureDepartmentRoom: ({ department_id, title }) => groupRooms.ensureDepartmentRoom({ department_id, title, adopt_room_id: roomForDepartment(department_id) }),
      syncDepartmentMembers: (department_id, desired) => groupRooms.syncDepartmentMembers(department_id, desired),
      archiveDepartmentRoom: department_id => groupRooms.archiveDepartmentRoom(department_id),
      deleteDepartmentRoom: department_id => groupRooms.deleteDepartmentRoom(department_id),
      setDepartmentGuard(fn) { guard = typeof fn === 'function' ? fn : () => false; return () => { guard = () => false; }; },
    },
  };
}
