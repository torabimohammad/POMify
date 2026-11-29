package tests;

import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

public class AddUserTestJavaPOMTest {

  @Test
  public void testAddUser() {
    LoginPage loginPage = new LoginPage();
    loginPage.login("admin", "admin123");

    UsersPage usersPage = new UsersPage();
    usersPage.navigateToUsersPage();
    usersPage.addUser(
      "usertest",
      "usertest123",
      "usertest123",
      "user@test.com",
      "Administrator"
    );

    assertTrue(usersPage.isUserAdded("usertest"));
  }
}
