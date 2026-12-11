const express = require("express");

const {
    getUsers,
    getUser,
    createUser,
    replaceUser,
    patchUser,
    deleteUser
} = require("./data");

const app = express();
const PORT = 3000;

app.use(express.json());

app.get("/users",(req,res) =>{
    res.status(200).json(getUsers());
});

app.get("/users/:id",(req,res) =>{
    const user = getUser(req.params.id);
    if(!user){
        return res.status(404).json({error:"User not found"});
    }
    res.status(200).json(user);
});

app.post("/users",(req,res) =>{
    const user = createUser(req.body);
    res.status(201).json(user);
});

app.put("/users/:id",(req,res)=>{
   const user = replaceUser(req.params.id,req.body);
   res.status(200).json(user);
});

app.patch("/users/:id",(req,res)=>{
    const user = patchUser(req.params.id,req.body);
    if(!user){
        return res.status(404).json({error:"User Not Found"});
    }
    res.status(200).json(user)
})

app.delete("/users/:id",(req,res) =>{
    const deleted = deleteUser(req.params.id)
    if(!deleted){
        return res.status(404).json({error:"User not found"});
    }
    res.status(204).end();
})

app.listen(PORT,()=>{
    console.log(`API running at http://localhost:${PORT}`);
});
