const users = new Map();

for (let i=1;i<=10000;i++){
  users.set(i,{
    id:i,
    name: `User ${i}`,
    email: `user${i}@example.test`,
    phone: `90000${String(i).padStart(4,"0")}`,
    age: 18 + (i%45),
  })
}

let nextId = 10001;

function getUsers(){
    return Array.from(users.values()).slice(0,50);
}

function getUser(id){
    return users.get(Number(id));
}

function createUser(data){
    const user = {
        id: nextId++,
        ...data
    }
    users.set(user.id,user);
    return user;
}

function replaceUser(id,data){
    const user = {
        id: Number(id),
        ...data
    }
    users.set(user.id,user);
    return user;
}

function patchUser(id, data) {
    const user = users.get(Number(id));

    if (!user) return null;

    Object.assign(user, data);
    return user;
}

function deleteUser(id){
    return users.delete(Number(id));
}

module.exports = {
    getUsers,
    getUser,
    createUser,
    replaceUser,
    patchUser,
    deleteUser
};


